const crypto = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const { openDatabase, transaction } = require('./db');
const { verify } = require('./signature');
const { validateOrderCreated, validateWaiterCall } = require('./validate');
const {
    STATUSES,
    isValidStatus,
    canTransition,
    allowedNextStatuses,
    transitionError,
    isFinalStatus,
} = require('./status-machine');
const { enqueueStatusEvent, createDeliveryWorker, listDeliveries } = require('./delivery');
const { enrichOrder, sortOrdersByPriority, sortWaiterCalls } = require('./kitchen');
const { getStats } = require('./stats');
const { createStaffAuth } = require('./auth');
const { createEventHub } = require('./events');

const REASON_LABELS = {
    service: 'Přivolání obsluhy',
    bill: 'Chceme platit',
};

function normalizeText(value) {
    return String(value || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
}

function createApp(config) {
    const log = config.quiet ? () => {} : (...args) => console.log(...args);
    const db = openDatabase(config.dbPath);
    const app = express();
    const server = http.createServer(app);
    const events = createEventHub();

    // Ve vývoji bez nastaveného STAFF_PIN vygenerujeme 4místný PIN automaticky
    const pinGenerated = !config.staffPin && config.env !== 'production';
    const staffPin = config.staffPin || (pinGenerated ? String(crypto.randomInt(1000, 10000)) : '');

    const auth = createStaffAuth({ db, config, resolvedPin: staffPin });
    const delivery = createDeliveryWorker({
        db,
        config,
        log,
        onUpdate(info) {
            events.broadcast('webhook.updated', info);
        },
    });

    app.disable('x-powered-by');
    app.use(express.json({ limit: '64kb', verify: (req, res, buf) => { req.rawBody = buf; } }));

    // Ověření HMAC podpisu příchozích událostí (formát viz docs/contract.md)
    function requireSignature(req, res, next) {
        if (!config.webhookSecret) return res.status(503).json({ error: 'WEBHOOK_SECRET není nastaven' });
        if (!verify(req.rawBody, req.get('x-webhook-signature'), config.webhookSecret)) {
            return res.status(401).json({ error: 'Neplatný podpis' });
        }
        next();
    }

    // Vývojářské endpointy (pro CLI `npm run status` a integrační testy):
    // s DEV_API_TOKEN vyžadují X-Dev-Token, v produkci bez tokenu jsou vypnuté (404).
    function requireDevAccess(req, res, next) {
        if (config.devApiToken) {
            if (req.get('x-dev-token') !== config.devApiToken) return res.status(403).json({ error: 'Chybí X-Dev-Token' });
            return next();
        }
        if (config.env === 'production') return res.sendStatus(404);
        next();
    }

    // Callback smí mířit na nakonfigurovanou adresu, nebo (v automatickém režimu) přesně na ten
    // počítač, který podepsanou objednávku poslal – nikdy na cizí adresu
    function allowedCallbacks(req) {
        const allowed = [...config.allowedCallbackUrls];
        const url = req.body?.data?.callbackUrl;
        if (config.callbackAuto && URL.canParse(url)) {
            const { protocol, hostname, pathname } = new URL(url);
            const sender = req.socket.remoteAddress.replace(/^::ffff:/, '');
            if (protocol === 'http:' && hostname === sender && pathname === '/update') allowed.push(url);
        }
        return allowed;
    }

    function getRawOrder(id) {
        const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
        if (!order) return null;
        order.items = db.prepare('SELECT product_id, name, quantity, unit_price, note FROM order_items WHERE order_id = ?').all(id);
        return order;
    }

    function getActiveCallsByTable() {
        const map = new Map();
        const rows = db.prepare('SELECT table_id, reason FROM waiter_calls WHERE handled_at IS NULL').all();
        for (const r of rows) {
            // 'bill' má přednost před 'service'
            if (r.reason === 'bill' || !map.has(r.table_id)) map.set(r.table_id, r.reason);
        }
        return map;
    }

    function getDeliveryStatusByOrder() {
        const map = new Map();
        const rows = db.prepare('SELECT order_id, status FROM webhook_outbox').all();
        for (const r of rows) {
            const prev = map.get(r.order_id);
            if (r.status === 'failed') map.set(r.order_id, 'failed');
            else if (r.status === 'pending' && prev !== 'failed') map.set(r.order_id, 'pending');
            else if (r.status === 'delivered' && !prev) map.set(r.order_id, 'delivered');
        }
        return map;
    }

    function getEnrichedOrder(id) {
        const raw = getRawOrder(id);
        if (!raw) return null;
        return enrichOrder(raw, {
            activeCallsByTable: getActiveCallsByTable(),
            deliveryByOrder: getDeliveryStatusByOrder(),
            waitThresholdMin: config.waitThresholdMin,
        });
    }

    function formatWaiterCall(row, nowMs = Date.now()) {
        const createdMs = Date.parse(row.created_at) || nowMs;
        const endMs = row.handled_at ? (Date.parse(row.handled_at) || nowMs) : nowMs;
        return {
            id: row.id,
            tableId: row.table_id,
            reason: row.reason,
            reasonLabel: REASON_LABELS[row.reason] || row.reason,
            createdAt: row.created_at,
            receivedAt: row.received_at,
            handledAt: row.handled_at || null,
            waitingMinutes: Math.max(0, Math.floor((endMs - createdMs) / 60000)),
        };
    }

    // Společná změna stavu objednávky: stavový automat + verze +1 + zápis do outboxu v JEDNÉ transakci
    function changeOrderStatus(orderId, nextStatus) {
        if (!isValidStatus(nextStatus)) {
            return {
                httpStatus: 400,
                body: { error: `status musí být jeden z: ${STATUSES.join(', ')}` },
            };
        }

        const outcome = transaction(db, () => {
            const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
            if (!order) return { kind: 'not_found' };

            if (!canTransition(order.status, nextStatus)) {
                return {
                    kind: 'invalid_transition',
                    from: order.status,
                    to: nextStatus,
                    allowed: allowedNextStatuses(order.status),
                    error: transitionError(order.status, nextStatus),
                };
            }

            const now = new Date().toISOString();
            const nextVersion = order.version + 1;
            const deliveredAt = nextStatus === 'delivered' ? now : order.delivered_at;

            db.prepare(`
                UPDATE orders
                SET status = ?, version = ?, updated_at = ?, status_changed_at = ?, delivered_at = ?
                WHERE id = ?
            `).run(nextStatus, nextVersion, now, now, deliveredAt, order.id);

            const queued = enqueueStatusEvent(db, {
                orderId: order.id,
                callbackUrl: order.callback_url,
                status: nextStatus,
                version: nextVersion,
                nowIso: now,
            });

            return {
                kind: 'ok',
                orderId: order.id,
                status: nextStatus,
                version: nextVersion,
                eventId: queued.eventId,
            };
        });

        if (outcome.kind === 'not_found') {
            return { httpStatus: 404, body: { error: 'Objednávka neexistuje' } };
        }
        if (outcome.kind === 'invalid_transition') {
            return {
                httpStatus: 409,
                body: {
                    error: outcome.error,
                    from: outcome.from,
                    to: outcome.to,
                    allowed: outcome.allowed,
                },
            };
        }

        events.broadcast('order.updated', {
            orderId: outcome.orderId,
            status: outcome.status,
            version: outcome.version,
        });
        delivery.kick();

        return { httpStatus: 200, outcome };
    }

    // ---------- Kontraktové endpointy (WebSocket server -> Webhook server) ----------

    app.get('/health', (req, res) => {
        res.json({ ok: true, service: 'pubsys-webhook' });
    });

    app.post('/order', requireSignature, (req, res) => {
        const errors = validateOrderCreated(req.body, allowedCallbacks(req));
        if (errors.length) return res.status(400).json({ error: 'Neplatná objednávka', details: errors });

        const { eventId, data } = req.body;
        const result = transaction(db, () => {
            // Idempotence: stejná objednávka (nebo stejné eventId) se uloží jen jednou
            const existing = db.prepare('SELECT id FROM orders WHERE id = ? OR created_event_id = ?').get(data.id, eventId);
            if (existing) return 'duplicate';

            const now = new Date().toISOString();
            db.prepare(`
                INSERT INTO orders
                    (id, table_id, callback_url, status, version, total, currency, created_event_id, received_at, updated_at, status_changed_at)
                VALUES (?, ?, ?, 'pending', 1, ?, ?, ?, ?, ?, ?)
            `).run(data.id, data.tableId, data.callbackUrl, data.total, data.currency, eventId, now, now, now);

            const insertItem = db.prepare('INSERT INTO order_items (order_id, product_id, name, quantity, unit_price, note) VALUES (?, ?, ?, ?, ?, ?)');
            for (const item of data.items) {
                insertItem.run(data.id, item.productId, item.name, item.quantity, item.unitPrice, item.note || '');
            }
            return 'created';
        });

        log(`[order] ${data.id} stůl ${data.tableId}: ${result}`);
        if (result === 'created') {
            events.broadcast('order.created', { orderId: data.id, tableId: data.tableId });
        }
        res.status(202).json({ accepted: true, orderId: data.id, duplicate: result === 'duplicate' });
    });

    app.post('/waiter-call', requireSignature, (req, res) => {
        const errors = validateWaiterCall(req.body);
        if (errors.length) return res.status(400).json({ error: 'Neplatný požadavek', details: errors });
        const d = req.body.data;
        const info = db.prepare('INSERT OR IGNORE INTO waiter_calls (id, table_id, reason, created_at, received_at) VALUES (?, ?, ?, ?, ?)')
            .run(d.id, d.tableId, d.reason, d.createdAt || req.body.timestamp, new Date().toISOString());
        log(`[waiter] stůl ${d.tableId}: ${d.reason}`);
        if (info.changes > 0) {
            events.broadcast('waiter_call.created', { id: d.id, tableId: d.tableId, reason: d.reason });
        }
        res.status(202).json({ accepted: true });
    });

    // ---------- Vývojářské / CLI endpointy (`npm run status`) ----------

    app.get('/orders', requireDevAccess, (req, res) => {
        const ids = db.prepare('SELECT id FROM orders ORDER BY received_at DESC LIMIT 100').all();
        res.json(ids.map((r) => getRawOrder(r.id)));
    });

    app.get('/waiter-calls', requireDevAccess, (req, res) => {
        res.json(db.prepare('SELECT * FROM waiter_calls ORDER BY received_at DESC LIMIT 100').all());
    });

    app.patch('/orders/:id/status', requireDevAccess, (req, res) => {
        const result = changeOrderStatus(req.params.id, req.body?.status);
        if (result.httpStatus !== 200) return res.status(result.httpStatus).json(result.body);
        const order = getRawOrder(req.params.id);
        return res.json({ order, webhook: { eventId: result.outcome.eventId, status: 'pending' } });
    });

    // ---------- Rozhraní obsluhy (/api/staff/*) ----------

    app.post('/api/staff/login', auth.login);
    app.post('/api/staff/logout', auth.requireStaff, auth.logout);
    app.get('/api/staff/session', auth.requireStaff, auth.sessionInfo);

    app.get('/api/staff/events', auth.requireStaff, (req, res) => {
        events.addClient(req, res);
    });

    app.get('/api/staff/orders', auth.requireStaff, (req, res) => {
        const station = ['bar', 'kitchen'].includes(req.query.station) ? req.query.station : 'all';
        const statusFilter = isValidStatus(req.query.status) ? req.query.status : null;
        const tableFilter = req.query.table ? Number(req.query.table) : null;
        const search = normalizeText(req.query.search).trim();
        const includeFinished = req.query.includeFinished !== '0' && req.query.includeFinished !== 'false';

        const activeCallsByTable = getActiveCallsByTable();
        const deliveryByOrder = getDeliveryStatusByOrder();
        const nowMs = Date.now();

        const rawOrders = db.prepare('SELECT * FROM orders ORDER BY received_at DESC LIMIT 200').all();
        const itemsStmt = db.prepare('SELECT product_id, name, quantity, unit_price, note FROM order_items WHERE order_id = ?');

        let list = rawOrders.map((row) => {
            row.items = itemsStmt.all(row.id);
            return enrichOrder(row, {
                activeCallsByTable,
                deliveryByOrder,
                nowMs,
                waitThresholdMin: config.waitThresholdMin,
            });
        });

        if (!includeFinished) list = list.filter((o) => !isFinalStatus(o.status));
        if (station !== 'all') list = list.filter((o) => o.stations.includes(station));
        if (statusFilter) list = list.filter((o) => o.status === statusFilter);
        if (Number.isInteger(tableFilter) && tableFilter > 0) list = list.filter((o) => o.tableId === tableFilter);
        if (search) {
            list = list.filter((o) => {
                if (normalizeText(o.id).includes(search)) return true;
                if (`stul ${o.tableId}`.includes(search) || String(o.tableId) === search) return true;
                return o.items.some((i) => normalizeText(i.name).includes(search) || normalizeText(i.note).includes(search));
            });
        }

        res.json({ orders: sortOrdersByPriority(list) });
    });

    app.get('/api/staff/orders/:id', auth.requireStaff, (req, res) => {
        const order = getEnrichedOrder(req.params.id);
        if (!order) return res.status(404).json({ error: 'Objednávka neexistuje' });
        const webhooks = listDeliveries(db, { limit: 50 }).filter((w) => w.orderId === order.id);
        res.json({ order, webhooks });
    });

    app.patch('/api/staff/orders/:id/status', auth.requireStaff, (req, res) => {
        const result = changeOrderStatus(req.params.id, req.body?.status);
        if (result.httpStatus !== 200) return res.status(result.httpStatus).json(result.body);
        const order = getEnrichedOrder(req.params.id);
        return res.json({ order, eventId: result.outcome.eventId });
    });

    app.get('/api/staff/waiter-calls', auth.requireStaff, (req, res) => {
        const filter = req.query.status || 'all';
        const rows = db.prepare('SELECT * FROM waiter_calls ORDER BY received_at DESC LIMIT 200').all();
        const nowMs = Date.now();
        let calls = rows.map((row) => formatWaiterCall(row, nowMs));
        if (filter === 'open') calls = calls.filter((c) => !c.handledAt);
        else if (filter === 'handled') calls = calls.filter((c) => Boolean(c.handledAt));
        res.json({ calls: sortWaiterCalls(calls) });
    });

    app.post('/api/staff/waiter-calls/:id/handle', auth.requireStaff, (req, res) => {
        const row = db.prepare('SELECT * FROM waiter_calls WHERE id = ?').get(req.params.id);
        if (!row) return res.status(404).json({ error: 'Přivolání neexistuje' });

        if (!row.handled_at) {
            const now = new Date().toISOString();
            db.prepare('UPDATE waiter_calls SET handled_at = ? WHERE id = ?').run(now, row.id);
            row.handled_at = now;
            events.broadcast('waiter_call.handled', { id: row.id, tableId: row.table_id });
        }

        res.json({ call: formatWaiterCall(row) });
    });

    app.get('/api/staff/webhooks', auth.requireStaff, (req, res) => {
        const status = req.query.status || 'all';
        const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
        res.json({ webhooks: listDeliveries(db, { status, limit }) });
    });

    app.post('/api/staff/webhooks/:eventId/retry', auth.requireStaff, (req, res) => {
        const result = delivery.retryEvent(req.params.eventId);
        if (result.error === 'not_found') return res.status(404).json({ error: 'Webhook neexistuje' });
        if (result.error === 'already_delivered') return res.status(409).json({ error: 'Webhook už byl úspěšně doručen' });
        const item = listDeliveries(db, { limit: 200 }).find((w) => w.eventId === req.params.eventId) || null;
        return res.json({ webhook: item });
    });

    app.get('/api/staff/stats', auth.requireStaff, (req, res) => {
        res.json(getStats(db));
    });

    app.use('/api/staff', (req, res) => {
        res.status(404).json({ error: 'Endpoint nenalezen' });
    });

    // ---------- Statické soubory a lokální fonty ----------

    app.use('/fonts/barlow-condensed', express.static(path.join(__dirname, '..', 'node_modules', '@fontsource', 'barlow-condensed')));
    app.use('/fonts/source-sans-3', express.static(path.join(__dirname, '..', 'node_modules', '@fontsource', 'source-sans-3')));
    app.use(express.static(path.join(__dirname, '..', 'public')));

    // Jednotné zpracování chyb JSON těla
    app.use((err, req, res, next) => {
        if (err.type === 'entity.parse.failed') {
            return res.status(400).json({ error: 'Tělo požadavku není platný JSON.' });
        }
        if (err.type === 'entity.too.large') {
            return res.status(413).json({ error: 'Požadavek je příliš velký.' });
        }
        console.error(err);
        res.status(500).json({ error: 'Na serveru nastala chyba.' });
    });

    function listen() {
        return new Promise((resolve) => {
            server.listen(config.port, config.host, () => {
                delivery.start();
                events.start();
                resolve(server.address().port);
            });
        });
    }

    async function stop() {
        await delivery.stop();
        events.close();
        if (server.listening) {
            await new Promise((resolve) => {
                server.close(() => resolve());
                server.closeAllConnections?.();
            });
        }
        db.close();
    }

    return { app, server, db, delivery, events, staffPin, pinGenerated, listen, stop };
}

module.exports = { createApp };
