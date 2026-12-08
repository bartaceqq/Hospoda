const { sign } = require('./signature');

// Persistentní fronta událostí pro partnerský server (tzv. outbox).
// Každá událost se uloží do SQLite a odtud se odesílá – i po restartu serveru.
// Při opakování posíláme PŘESNĚ stejné tělo (a tedy stejné eventId).

function createPartnerClient({ db, config, log, onOrderDelivery, onPartnerStatus }) {
    let online = null; // null = zatím nevíme
    let busy = false;
    let timers = [];

    function setOnline(value) {
        if (online === value) return;
        if (online === false && value === true) {
            // Partner je zpět – čekající události zkusíme hned, ne až po uplynutí backoffu
            db.prepare("UPDATE outbox SET next_attempt_at = ? WHERE status = 'pending'").run(Date.now());
        }
        online = value;
        log(`[partner] ${value ? 'dostupný' : 'NEDOSTUPNÝ'} (${config.partnerUrl})`);
        onPartnerStatus(status());
    }

    function status() {
        const pending = db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE status = 'pending'").get().n;
        return { online, pendingDeliveries: pending };
    }

    // 2 s, 4 s, 8 s, … max. 5 min, + náhodných 0–20 % aby nenarážely všechny pokusy naráz
    function backoff(attempts) {
        const delay = Math.min(config.retryBaseMs * 2 ** (attempts - 1), config.retryMaxMs);
        return Math.round(delay * (1 + Math.random() * 0.2));
    }

    function setOrderDelivery(orderId, state, error = null) {
        if (!orderId) return;
        const result = db.prepare(`
            UPDATE orders SET delivery_state = ?, delivery_error = ?, updated_at = ?
            WHERE id = ? AND delivery_state != 'delivered' AND (delivery_state IS NOT ? OR delivery_error IS NOT ?)
        `).run(state, error, new Date().toISOString(), orderId, state, error);
        if (result.changes > 0) onOrderDelivery(orderId);
    }

    async function deliver(row) {
        const attempt = row.attempts + 1;
        let response;
        let body = row.payload;
        // Objednávka mohla vzniknout dřív, než jsme partnera našli (nebo se změnila IP):
        // doplníme aktuální callbackUrl. eventId i ID objednávky zůstávají stejné.
        if (config.publicAuto && row.event_type === 'order.created') {
            const event = JSON.parse(body);
            event.data.callbackUrl = `${config.publicUrl}/update`;
            body = JSON.stringify(event);
        }
        try {
            response = await fetch(config.partnerUrl + row.path, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Webhook-Signature': sign(body, config.webhookSecret),
                    'X-Event-Id': row.event_id,
                },
                body,
                signal: AbortSignal.timeout(config.partnerTimeoutMs),
            });
        } catch (err) {
            const reason = err.name === 'TimeoutError' ? 'timeout' : (err.cause?.code || err.message);
            setOnline(false);
            return retryLater(row, attempt, `síťová chyba: ${reason}`);
        }

        // 2xx = přijato. 409 = partner událost/objednávku už má (předchozí pokus prošel, jen se ztratila odpověď).
        if (response.ok || response.status === 409) {
            setOnline(true);
            db.prepare("UPDATE outbox SET status = 'sent', attempts = ?, sent_at = ?, last_error = NULL WHERE event_id = ?")
                .run(attempt, new Date().toISOString(), row.event_id);
            setOrderDelivery(row.order_id, 'delivered');
            log(`[partner] ${row.event_type} ${row.event_id} doručeno (HTTP ${response.status})`);
            return;
        }

        const text = (await response.text().catch(() => '')).slice(0, 300);

        // Trvalá chyba (špatná data, neplatný podpis…) – opakování nepomůže
        if (response.status >= 400 && response.status < 500 && ![408, 425, 429].includes(response.status)) {
            setOnline(true);
            const error = `HTTP ${response.status}: ${text}`;
            db.prepare("UPDATE outbox SET status = 'failed', attempts = ?, last_error = ? WHERE event_id = ?")
                .run(attempt, error, row.event_id);
            setOrderDelivery(row.order_id, 'failed', error);
            log(`[partner] ${row.event_type} ${row.event_id} ODMÍTNUTO – ${error}`);
            return;
        }

        if (response.status >= 500) setOnline(false);
        return retryLater(row, attempt, `HTTP ${response.status}: ${text}`);
    }

    function retryLater(row, attempt, error) {
        if (attempt >= config.retryMaxAttempts) {
            db.prepare("UPDATE outbox SET status = 'failed', attempts = ?, last_error = ? WHERE event_id = ?")
                .run(attempt, `vyčerpány pokusy – ${error}`, row.event_id);
            setOrderDelivery(row.order_id, 'failed', error);
            return;
        }
        const wait = backoff(attempt);
        db.prepare('UPDATE outbox SET attempts = ?, next_attempt_at = ?, last_error = ? WHERE event_id = ?')
            .run(attempt, Date.now() + wait, error, row.event_id);
        setOrderDelivery(row.order_id, 'retrying', null);
        log(`[partner] ${row.event_type} ${row.event_id} pokus ${attempt} selhal (${error}), další za ${Math.round(wait / 1000)} s`);
    }

    async function processQueue() {
        if (busy) return;
        busy = true;
        try {
            const due = db.prepare(`
                SELECT * FROM outbox WHERE status = 'pending' AND next_attempt_at <= ?
                ORDER BY created_at LIMIT 20
            `).all(Date.now());
            for (const row of due) {
                await deliver(row);
                // Když partner zrovna nežije, nemá smysl zkoušet zbytek fronty hned
                if (online === false) break;
            }
        } catch (err) {
            log(`[partner] chyba fronty: ${err.message}`);
        } finally {
            busy = false;
        }
    }

    async function checkHealth() {
        try {
            const res = await fetch(`${config.partnerUrl}/health`, { signal: AbortSignal.timeout(3000) });
            setOnline(res.ok);
        } catch {
            setOnline(false);
        }
    }

    function start() {
        checkHealth();
        processQueue();
        timers = [
            setInterval(processQueue, 1000),
            setInterval(checkHealth, 15000),
        ];
    }

    function stop() {
        timers.forEach(clearInterval);
        timers = [];
    }

    return { start, stop, kick: processQueue, status, checkHealth, backoff };
}

module.exports = { createPartnerClient };
