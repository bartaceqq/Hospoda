const express = require('express');
const { AppError } = require('../errors');
const { verify } = require('../signature');
const { applyStatusEvent } = require('../orders');

// Příjem webhooků od partnerského (Webhook) serveru: POST /update
function createWebhookRouter({ db, config, hub, log }) {
    const router = express.Router();

    router.post('/update', (req, res) => {
        if (!config.webhookSecret) {
            throw new AppError(503, 'not_configured', 'Server nemá nastavený WEBHOOK_SECRET.');
        }
        // Podpis ověřujeme nad PŮVODNÍMI bajty těla (req.rawBody), ne nad znovu serializovaným JSONem
        if (!verify(req.rawBody, req.get('x-webhook-signature'), config.webhookSecret)) {
            throw new AppError(401, 'invalid_signature', 'Neplatný podpis webhooku.');
        }

        const { result, order } = applyStatusEvent(db, req.body);
        log(`[webhook] ${req.body.eventId} ${req.body.data.orderId} -> ${req.body.data.status} v${req.body.data.version}: ${result}`);

        if (result === 'applied') {
            hub.sendToTable(order.tableId, 'order.updated', {
                orderId: order.id,
                tableId: order.tableId,
                status: order.status,
                statusLabel: order.statusLabel,
                version: order.version,
                deliveryState: order.deliveryState,
                order,
            });
        }

        res.status(200).json({ result, orderId: order.id, status: order.status, version: order.version });
    });

    return router;
}

// Ochrana administrátorských endpointů – bez nastaveného ADMIN_TOKEN jsou vypnuté
function requireAdmin(config) {
    return (req, res, next) => {
        if (!config.adminToken) return next(new AppError(404, 'not_found', 'Nenalezeno.'));
        if (req.get('x-admin-token') !== config.adminToken) {
            return next(new AppError(403, 'forbidden', 'Chybí oprávnění.'));
        }
        next();
    };
}

module.exports = { createWebhookRouter, requireAdmin };
