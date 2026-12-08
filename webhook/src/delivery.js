const crypto = require('node:crypto');
const { sign } = require('./signature');

// Trvalé HTTP chyby – opakování by nepomohlo (špatná data, podpis nebo neexistující objednávka)
const PERMANENT_HTTP_ERRORS = new Set([400, 401, 403, 404, 422]);

function isPermanentHttpError(status) {
    if (PERMANENT_HTTP_ERRORS.has(status)) return true;
    return status >= 400 && status < 500 && ![408, 425, 429].includes(status);
}

// Vytvoří událost order.status_changed a uloží ji do outboxu.
// Volá se uvnitř STEJNÉ databázové transakce jako změna stavu objednávky.
function enqueueStatusEvent(db, { orderId, callbackUrl, status, version, nowIso }) {
    const event = {
        eventId: crypto.randomUUID(),
        eventType: 'order.status_changed',
        schemaVersion: 1,
        timestamp: nowIso,
        data: { orderId, status, version },
    };
    const payload = JSON.stringify(event);
    db.prepare(`
        INSERT INTO webhook_outbox
            (event_id, order_id, version, callback_url, payload, status, attempts, next_attempt_at, created_at)
        VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?)
    `).run(event.eventId, orderId, version, callbackUrl, payload, Date.now(), nowIso);

    return { eventId: event.eventId, payload, event };
}

// Persistentní doručovač webhooků:
// - opakuje se STEJNÝM eventId a STEJNÝM tělem,
// - doručuje události jedné objednávky přísně v pořadí version,
// - ukládá každý jednotlivý pokus do tabulky webhook_attempts,
// - přežije restart serveru.
function createDeliveryWorker({ db, config, log, onUpdate = () => {} }) {
    let timer = null;
    let busy = false;
    let rerun = false;
    let stopped = false;
    let activeRun = null;
    let activeController = null;

    // Exponenciální backoff: 2 s, 4 s, 8 s, … max. 5 min (+0–20 % náhoda, max. strop retryMaxMs)
    function backoff(attempt) {
        const base = Math.min(config.retryBaseMs * 2 ** (attempt - 1), config.retryMaxMs);
        return Math.min(Math.round(base * (1 + Math.random() * 0.2)), config.retryMaxMs);
    }

    function recordAttempt({ row, attemptNumber, status, body, error, durationMs, attemptedAt }) {
        db.prepare(`
            INSERT INTO webhook_attempts
                (event_id, order_id, version, attempt, response_status, response_body, error, duration_ms, attempted_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(row.event_id, row.order_id, row.version, attemptNumber, status, body, error, durationMs, attemptedAt);
    }

    async function deliverRow(row) {
        if (stopped) return false;

        const nextAttemptNumber = db.prepare(
            'SELECT COALESCE(MAX(attempt), 0) + 1 AS n FROM webhook_attempts WHERE event_id = ?',
        ).get(row.event_id).n;
        const attemptCount = row.attempts + 1;
        const startedAt = Date.now();
        const attemptedAt = new Date(startedAt).toISOString();

        const controller = new AbortController();
        activeController = controller;
        const timeoutSignal = AbortSignal.timeout(config.webhookTimeoutMs);
        const signal = AbortSignal.any([controller.signal, timeoutSignal]);

        let response = null;
        let responseText = null;
        let error = null;

        try {
            response = await fetch(row.callback_url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Webhook-Signature': sign(row.payload, config.webhookSecret),
                    'X-Event-Id': row.event_id,
                },
                body: row.payload,
                signal,
            });
            responseText = (await response.text().catch(() => '')).slice(0, 300);
        } catch (err) {
            if (stopped || controller.signal.aborted) return false;
            error = timeoutSignal.aborted || err.name === 'TimeoutError'
                ? 'timeout'
                : (err.cause?.code || err.message);
        } finally {
            if (activeController === controller) activeController = null;
        }

        if (stopped) return false;

        const durationMs = Date.now() - startedAt;

        // 2xx = úspěšně doručeno
        if (response && response.ok) {
            const now = new Date().toISOString();
            recordAttempt({
                row,
                attemptNumber: nextAttemptNumber,
                status: response.status,
                body: responseText,
                error: null,
                durationMs,
                attemptedAt,
            });
            db.prepare(`
                UPDATE webhook_outbox
                SET status = 'delivered', attempts = ?, last_status = ?, last_error = NULL, delivered_at = ?
                WHERE event_id = ?
            `).run(attemptCount, response.status, now, row.event_id);
            log(`[webhook] ${row.order_id} v${row.version} doručeno (HTTP ${response.status}, pokus ${nextAttemptNumber})`);
            onUpdate({ eventId: row.event_id, orderId: row.order_id, status: 'delivered' });
            return true;
        }

        // Trvalá chyba (400/401/403/404/422) – neopakujeme
        if (response && isPermanentHttpError(response.status)) {
            const msg = `HTTP ${response.status}${responseText ? `: ${responseText}` : ''}`;
            recordAttempt({
                row,
                attemptNumber: nextAttemptNumber,
                status: response.status,
                body: responseText,
                error: msg,
                durationMs,
                attemptedAt,
            });
            db.prepare(`
                UPDATE webhook_outbox
                SET status = 'failed', attempts = ?, last_status = ?, last_error = ?
                WHERE event_id = ?
            `).run(attemptCount, response.status, msg, row.event_id);
            log(`[webhook] ${row.order_id} v${row.version} TRVALÁ CHYBA (${msg})`);
            onUpdate({ eventId: row.event_id, orderId: row.order_id, status: 'failed' });
            return false;
        }

        // Dočasná chyba (5xx, 408, 429, timeout, síťová chyba) – naplánujeme opakování
        const statusCode = response ? response.status : null;
        const msg = response
            ? `HTTP ${response.status}${responseText ? `: ${responseText}` : ''}`
            : `síťová chyba: ${error}`;

        recordAttempt({
            row,
            attemptNumber: nextAttemptNumber,
            status: statusCode,
            body: responseText,
            error: msg,
            durationMs,
            attemptedAt,
        });

        if (attemptCount >= config.retryMaxAttempts) {
            db.prepare(`
                UPDATE webhook_outbox
                SET status = 'failed', attempts = ?, last_status = ?, last_error = ?
                WHERE event_id = ?
            `).run(attemptCount, statusCode, `Vyčerpány pokusy – ${msg}`, row.event_id);
            log(`[webhook] ${row.order_id} v${row.version} selhalo po ${attemptCount} pokusech (${msg})`);
            onUpdate({ eventId: row.event_id, orderId: row.order_id, status: 'failed' });
            return false;
        }

        const waitMs = backoff(attemptCount);
        db.prepare(`
            UPDATE webhook_outbox
            SET attempts = ?, next_attempt_at = ?, last_status = ?, last_error = ?
            WHERE event_id = ?
        `).run(attemptCount, Date.now() + waitMs, statusCode, msg, row.event_id);
        log(`[webhook] ${row.order_id} v${row.version} pokus ${nextAttemptNumber} selhal (${msg}), další za ${Math.round(waitMs / 1000)} s`);
        onUpdate({ eventId: row.event_id, orderId: row.order_id, status: 'pending' });
        return false;
    }

    // Vybere vždy jen NEJNIŽŠÍ čekající verzi pro každou objednávku – zachová striktní pořadí událostí
    function selectDueRows() {
        return db.prepare(`
            SELECT o.*
            FROM webhook_outbox o
            WHERE o.status = 'pending'
              AND o.next_attempt_at <= ?
              AND NOT EXISTS (
                  SELECT 1 FROM webhook_outbox prev
                  WHERE prev.order_id = o.order_id
                    AND prev.status = 'pending'
                    AND prev.version < o.version
              )
            ORDER BY o.created_at ASC, o.version ASC
            LIMIT 20
        `).all(Date.now());
    }

    async function runLoop() {
        try {
            let keepGoing = true;
            while (keepGoing && !stopped) {
                keepGoing = false;
                const due = selectDueRows();
                for (const row of due) {
                    if (stopped) break;
                    const delivered = await deliverRow(row);
                    // Pokud se událost doručila, mohla se uvolnit další verze téže objednávky – zkontrolujeme hned znovu
                    if (delivered) keepGoing = true;
                }
            }
        } catch (err) {
            if (!stopped) log(`[webhook] chyba fronty: ${err.message}`);
        } finally {
            busy = false;
            activeRun = null;
            if (rerun && !stopped) {
                rerun = false;
                processQueue();
            }
        }
    }

    function processQueue() {
        if (stopped) return Promise.resolve();
        if (busy) {
            rerun = true;
            return activeRun || Promise.resolve();
        }
        busy = true;
        activeRun = runLoop();
        return activeRun;
    }

    // Ruční opakování selhaného (nebo čekajícího) webhooku se stejným eventId a tělem
    function retryEvent(eventId) {
        const row = db.prepare('SELECT * FROM webhook_outbox WHERE event_id = ?').get(eventId);
        if (!row) return { error: 'not_found' };
        if (row.status === 'delivered') return { error: 'already_delivered' };

        const resetAttempts = row.attempts >= config.retryMaxAttempts ? 0 : row.attempts;
        db.prepare(`
            UPDATE webhook_outbox
            SET status = 'pending', attempts = ?, next_attempt_at = ?, last_error = NULL
            WHERE event_id = ?
        `).run(resetAttempts, Date.now(), eventId);

        onUpdate({ eventId: row.event_id, orderId: row.order_id, status: 'pending' });
        processQueue();
        return { ok: true, eventId: row.event_id };
    }

    function start() {
        if (timer || stopped) return;
        processQueue();
        timer = setInterval(processQueue, config.deliveryPollMs);
    }

    async function stop() {
        stopped = true;
        if (timer) {
            clearInterval(timer);
            timer = null;
        }
        if (activeController) {
            activeController.abort();
        }
        if (activeRun) {
            await activeRun.catch(() => {});
        }
    }

    return { start, stop, kick: processQueue, retryEvent, backoff };
}

// Vrátí seznam odchozích webhooků včetně historie všech pokusů
function listDeliveries(db, { status = 'all', limit = 100 } = {}) {
    const allowed = ['pending', 'delivered', 'failed'];
    const rows = allowed.includes(status)
        ? db.prepare(`
            SELECT w.*, o.table_id
            FROM webhook_outbox w
            LEFT JOIN orders o ON o.id = w.order_id
            WHERE w.status = ?
            ORDER BY w.created_at DESC, w.version DESC
            LIMIT ?
        `).all(status, limit)
        : db.prepare(`
            SELECT w.*, o.table_id
            FROM webhook_outbox w
            LEFT JOIN orders o ON o.id = w.order_id
            ORDER BY w.created_at DESC, w.version DESC
            LIMIT ?
        `).all(limit);

    const attemptsStmt = db.prepare(`
        SELECT id, attempt, response_status, response_body, error, duration_ms, attempted_at
        FROM webhook_attempts
        WHERE event_id = ?
        ORDER BY attempt DESC
    `);

    return rows.map((row) => {
        let targetStatus = null;
        try {
            targetStatus = JSON.parse(row.payload)?.data?.status || null;
        } catch {
            targetStatus = null;
        }
        return {
            eventId: row.event_id,
            orderId: row.order_id,
            tableId: row.table_id ?? null,
            version: row.version,
            targetStatus,
            callbackUrl: row.callback_url,
            status: row.status,
            attempts: row.attempts,
            nextAttemptAt: row.status === 'pending' ? new Date(row.next_attempt_at).toISOString() : null,
            lastStatus: row.last_status,
            lastError: row.last_error,
            createdAt: row.created_at,
            deliveredAt: row.delivered_at,
            attemptsHistory: attemptsStmt.all(row.event_id).map((a) => ({
                id: a.id,
                attempt: a.attempt,
                responseStatus: a.response_status,
                responseBody: a.response_body,
                error: a.error,
                durationMs: a.duration_ms,
                attemptedAt: a.attempted_at,
            })),
        };
    });
}

module.exports = {
    enqueueStatusEvent,
    createDeliveryWorker,
    listDeliveries,
    isPermanentHttpError,
};
