const crypto = require('node:crypto');
const { sign } = require('./signature');

// Odešle webhook order.status_changed na callbackUrl objednávky.
// INTEGRAČNÍ PROTOTYP: jeden pokus, výsledek se jen zapíše do webhook_log.
// TODO (partnerská skupina): persistentní fronta, opakování s backoffem, historie doručení.
async function sendStatusWebhook({ db, config, order, log }) {
    const event = {
        eventId: crypto.randomUUID(),
        eventType: 'order.status_changed',
        schemaVersion: 1,
        timestamp: new Date().toISOString(),
        data: { orderId: order.id, status: order.status, version: order.version },
    };
    const body = JSON.stringify(event);
    let status = null;
    let error = null;

    try {
        const res = await fetch(order.callback_url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Webhook-Signature': sign(body, config.webhookSecret),
                'X-Event-Id': event.eventId,
            },
            body,
            signal: AbortSignal.timeout(config.webhookTimeoutMs),
        });
        status = res.status;
        if (!res.ok) error = (await res.text()).slice(0, 300);
    } catch (err) {
        error = err.name === 'TimeoutError' ? 'timeout' : (err.cause?.code || err.message);
    }

    db.prepare('INSERT INTO webhook_log (event_id, order_id, payload, response_status, error, sent_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(event.eventId, order.id, body, status, error, event.timestamp);
    log(`[webhook] ${order.id} -> ${order.status} v${order.version}: ${status ?? 'neodesláno'} ${error ?? ''}`);
    return { eventId: event.eventId, responseStatus: status, error };
}

module.exports = { sendStatusWebhook };
