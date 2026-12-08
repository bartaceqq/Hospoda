const express = require('express');
const { openDatabase, transaction } = require('./db');
const { verify } = require('./signature');
const { STATUSES, validateOrderCreated, validateWaiterCall } = require('./validate');
const { sendStatusWebhook } = require('./webhook-sender');

function createApp(config) {
    const log = config.quiet ? () => {} : (...args) => console.log(...args);
    const db = openDatabase(config.dbPath);
    const app = express();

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

    // Testovací endpointy: v produkci jen s DEV_API_TOKEN, jinak úplně vypnuté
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

    function getOrder(id) {
        const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
        if (!order) return null;
        order.items = db.prepare('SELECT product_id, name, quantity, unit_price, note FROM order_items WHERE order_id = ?').all(id);
        return order;
    }

    app.get('/health', (req, res) => {
        res.json({ ok: true, service: 'pubsys-webhook' });
    });

    // Příjem objednávky od WebSocket serveru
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
                INSERT INTO orders (id, table_id, callback_url, status, version, total, currency, created_event_id, received_at, updated_at)
                VALUES (?, ?, ?, 'pending', 1, ?, ?, ?, ?, ?)
            `).run(data.id, data.tableId, data.callbackUrl, data.total, data.currency, eventId, now, now);
            const insertItem = db.prepare('INSERT INTO order_items (order_id, product_id, name, quantity, unit_price, note) VALUES (?, ?, ?, ?, ?, ?)');
            for (const item of data.items) {
                insertItem.run(data.id, item.productId, item.name, item.quantity, item.unitPrice, item.note || '');
            }
            return 'created';
        });

        log(`[order] ${data.id} stůl ${data.tableId}: ${result}`);
        // 202 Accepted = bezpečně uloženo a přijato ke zpracování (i pro duplicitu – druhá strana nemá opakovat)
        res.status(202).json({ accepted: true, orderId: data.id, duplicate: result === 'duplicate' });
    });

    // Přivolání obsluhy
    app.post('/waiter-call', requireSignature, (req, res) => {
        const errors = validateWaiterCall(req.body);
        if (errors.length) return res.status(400).json({ error: 'Neplatný požadavek', details: errors });
        const d = req.body.data;
        db.prepare('INSERT OR IGNORE INTO waiter_calls (id, table_id, reason, created_at, received_at) VALUES (?, ?, ?, ?, ?)')
            .run(d.id, d.tableId, d.reason, d.createdAt || req.body.timestamp, new Date().toISOString());
        log(`[waiter] stůl ${d.tableId}: ${d.reason}`);
        res.status(202).json({ accepted: true });
    });

    // ---------- Testovací (integrační) endpointy ----------

    app.get('/orders', requireDevAccess, (req, res) => {
        const ids = db.prepare('SELECT id FROM orders ORDER BY received_at DESC LIMIT 100').all();
        res.json(ids.map((r) => getOrder(r.id)));
    });

    app.get('/waiter-calls', requireDevAccess, (req, res) => {
        res.json(db.prepare('SELECT * FROM waiter_calls ORDER BY received_at DESC LIMIT 100').all());
    });

    // PROTOTYP: povolí libovolný přechod mezi stavy. TODO: skutečný stavový automat.
    app.patch('/orders/:id/status', requireDevAccess, async (req, res) => {
        const status = req.body?.status;
        if (!STATUSES.includes(status)) {
            return res.status(400).json({ error: `status musí být jeden z: ${STATUSES.join(', ')}` });
        }
        const order = getOrder(req.params.id);
        if (!order) return res.status(404).json({ error: 'Objednávka neexistuje' });

        // Každá změna zvýší verzi – WebSocket server podle ní pozná zastaralé události
        db.prepare('UPDATE orders SET status = ?, version = version + 1, updated_at = ? WHERE id = ?')
            .run(status, new Date().toISOString(), order.id);
        const updated = getOrder(order.id);
        const webhook = await sendStatusWebhook({ db, config, order: updated, log });
        res.json({ order: updated, webhook });
    });

    return { app, db };
}

module.exports = { createApp };
