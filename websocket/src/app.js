const http = require('node:http');
const path = require('node:path');
const express = require('express');
const { openDatabase } = require('./db');
const { AppError } = require('./errors');
const { closeVisit } = require('./tables');
const { getOrder } = require('./orders');
const { createSocketHub } = require('./ws');
const { createPartnerClient } = require('./partner');
const { createApiRouter } = require('./routes/api');
const { createWebhookRouter, requireAdmin } = require('./routes/webhook');

// Sestaví celou aplikaci. server.js ji jen spustí, testy si ji vytvoří s vlastní konfigurací.
function createApp(config) {
    const log = config.quiet ? () => {} : (...args) => console.log(...args);
    const db = openDatabase(config.dbPath);
    const app = express();
    const server = http.createServer(app);

    let partner = null;
    const hub = createSocketHub({ server, db, config, log, getPartnerStatus: () => partner.status() });

    partner = createPartnerClient({
        db,
        config,
        log,
        // Změna technického stavu předání -> pošleme aktuální objednávku jen jejímu stolu
        onOrderDelivery(orderId) {
            const order = getOrder(db, orderId);
            hub.sendToTable(order.tableId, 'order.updated', {
                orderId: order.id,
                tableId: order.tableId,
                status: order.status,
                statusLabel: order.statusLabel,
                version: order.version,
                deliveryState: order.deliveryState,
                order,
            });
        },
        onPartnerStatus(status) {
            hub.broadcast('partner.status', status);
        },
    });

    app.disable('x-powered-by');
    // rawBody potřebujeme pro ověření HMAC podpisu webhooku
    app.use(express.json({
        limit: '32kb',
        verify: (req, res, buf) => { req.rawBody = buf; },
    }));

    app.get('/health', (req, res) => {
        res.json({ ok: true, service: 'pubsys-websocket', partner: partner.status() });
    });

    app.use(createWebhookRouter({ db, config, hub, log }));
    app.use('/api', createApiRouter({ db, config, hub, partner }));

    // Obsluha/správce: uzavření návštěvy stolu (např. po zaplacení)
    app.post('/api/admin/tables/:id/close-visit', requireAdmin(config), (req, res) => {
        const tableId = Number(req.params.id);
        const visitId = closeVisit(db, tableId);
        if (!visitId) throw new AppError(404, 'table_not_found', 'Stůl neexistuje.');
        hub.resyncTable(tableId);
        res.json({ tableId, visitId });
    });

    app.get('/api/admin/outbox', requireAdmin(config), (req, res) => {
        res.json(db.prepare(`
            SELECT event_id, event_type, order_id, status, attempts, last_error, created_at, sent_at
            FROM outbox ORDER BY created_at DESC LIMIT 100
        `).all());
    });

    // Fonty jsou lokální (OFL licence) – tablet nepotřebuje internet
    app.use('/fonts/barlow-condensed', express.static(path.join(__dirname, '..', 'node_modules', '@fontsource', 'barlow-condensed')));
    app.use('/fonts/source-sans-3', express.static(path.join(__dirname, '..', 'node_modules', '@fontsource', 'source-sans-3')));
    app.use(express.static(path.join(__dirname, '..', 'public')));

    app.use('/api', (req, res, next) => next(new AppError(404, 'not_found', 'Nenalezeno.')));

    // Jednotný formát chyb: { error: { code, message } }
    app.use((err, req, res, next) => {
        if (err instanceof AppError) {
            return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
        }
        if (err.type === 'entity.parse.failed') {
            return res.status(400).json({ error: { code: 'invalid_json', message: 'Tělo požadavku není platný JSON.' } });
        }
        if (err.type === 'entity.too.large') {
            return res.status(413).json({ error: { code: 'too_large', message: 'Požadavek je příliš velký.' } });
        }
        console.error(err);
        res.status(500).json({ error: { code: 'server_error', message: 'Na serveru nastala chyba. Zkuste to prosím znovu.' } });
    });

    function listen() {
        return new Promise((resolve) => {
            server.listen(config.port, config.host, () => {
                partner.start();
                resolve(server.address().port);
            });
        });
    }

    function stop() {
        partner.stop();
        hub.close();
        return new Promise((resolve) => server.close(() => {
            db.close();
            resolve();
        }));
    }

    return { app, server, db, hub, partner, listen, stop };
}

module.exports = { createApp };
