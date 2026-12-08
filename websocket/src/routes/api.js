const express = require('express');
const crypto = require('node:crypto');
const { AppError } = require('../errors');
const { findTableByToken, currentVisitId } = require('../tables');
const { getMenu, createOrder, listVisitOrders } = require('../orders');

const WAITER_REASONS = { service: 'Přivolání obsluhy', bill: 'Chceme platit' };

function createApiRouter({ db, config, hub, partner }) {
    const router = express.Router();

    // Tablet posílá svůj token v hlavičce Authorization: Bearer <token>.
    // Číslo stolu NIKDY nebereme od klienta – zjistíme ho z tokenu.
    function requireTablet(req, res, next) {
        const header = req.get('authorization') || '';
        const token = header.startsWith('Bearer ') ? header.slice(7) : '';
        const table = findTableByToken(db, token);
        if (!table) {
            return next(new AppError(401, 'unauthorized', 'Tablet není přiřazen k žádnému stolu. Požádejte obsluhu.'));
        }
        req.table = table;
        req.visitId = currentVisitId(db, table.id);
        next();
    }

    router.get('/menu', (req, res) => {
        res.json(getMenu(db));
    });

    router.get('/session', requireTablet, (req, res) => {
        res.json({ tableId: req.table.id, tableName: req.table.name, visitId: req.visitId });
    });

    // Jednorázové načtení (např. pro ladění). Živé změny chodí výhradně přes WebSocket.
    router.get('/orders', requireTablet, (req, res) => {
        res.json({ ...listVisitOrders(db, req.visitId), partner: partner.status() });
    });

    router.post('/orders', requireTablet, (req, res) => {
        const { order, created } = createOrder(db, config, {
            tableId: req.table.id,
            visitId: req.visitId,
            items: req.body?.items,
            clientRequestId: req.body?.clientRequestId,
        });

        if (created) {
            hub.sendToTable(order.tableId, 'order.created', { order });
            partner.kick(); // zkusit předat obsluze hned, nečekat na další kolo fronty
        }
        res.status(created ? 201 : 200).json({ order, partner: partner.status() });
    });

    router.post('/waiter-calls', requireTablet, (req, res) => {
        const reason = req.body?.reason;
        if (!Object.hasOwn(WAITER_REASONS, reason)) {
            throw new AppError(400, 'invalid_reason', 'Neznámý důvod přivolání.');
        }

        const last = db.prepare('SELECT created_at FROM waiter_calls WHERE table_id = ? ORDER BY created_at DESC LIMIT 1')
            .get(req.table.id);
        if (last && Date.now() - Date.parse(last.created_at) < config.waiterCallCooldownMs) {
            throw new AppError(429, 'too_soon', 'Obsluha už je přivolaná, za chvíli dorazí.');
        }

        const call = { id: crypto.randomUUID(), tableId: req.table.id, reason, createdAt: new Date().toISOString() };
        const event = {
            eventId: crypto.randomUUID(),
            eventType: 'waiter.called',
            schemaVersion: 1,
            timestamp: call.createdAt,
            data: call,
        };
        db.prepare('INSERT INTO waiter_calls (id, table_id, visit_id, reason, created_at) VALUES (?, ?, ?, ?, ?)')
            .run(call.id, call.tableId, req.visitId, reason, call.createdAt);
        db.prepare(`
            INSERT INTO outbox (event_id, event_type, path, payload, next_attempt_at, created_at)
            VALUES (?, 'waiter.called', '/waiter-call', ?, ?, ?)
        `).run(event.eventId, JSON.stringify(event), Date.now(), call.createdAt);

        partner.kick();
        hub.sendToTable(call.tableId, 'waiter.called', { ...call, label: WAITER_REASONS[reason] });
        res.status(201).json({ call });
    });

    return router;
}

module.exports = { createApiRouter };
