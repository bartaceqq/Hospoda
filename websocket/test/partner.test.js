const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, api, fakePartner, waitFor, SECRET } = require('./helpers');
const { verify } = require('../src/signature');

test('nedostupný partner: fronta, opakování se stejným eventId', async (t) => {
    const partner = await fakePartner([503, 503, 202]);
    const app = await startApp({ PARTNER_URL: partner.url });
    t.after(() => { partner.close(); return app.stop(); });

    const { body } = await api(app.base, app.token(2))('POST', '/api/orders', { items: [{ productId: 1, quantity: 1 }] });
    const id = body.order.id;

    const order = await waitFor(() => {
        const row = app.db.prepare('SELECT delivery_state FROM orders WHERE id = ?').get(id);
        return row.delivery_state === 'delivered' && row;
    });
    assert.equal(order.delivery_state, 'delivered');

    const orders = partner.received.filter((r) => r.url === '/order');
    assert.equal(orders.length, 3);
    assert.equal(new Set(orders.map((r) => r.body.eventId)).size, 1, 'eventId se při opakování nemění');
    assert.ok(orders.every((r) => verify(Buffer.from(r.raw), r.signature, SECRET)), 'každý pokus je podepsaný');
    assert.equal(orders[0].body.data.status, 'pending');
    assert.equal(orders[0].body.data.callbackUrl, `${app.config.publicUrl}/update`);
});

test('trvalá chyba 400 se neopakuje', async (t) => {
    const partner = await fakePartner([400]);
    const app = await startApp({ PARTNER_URL: partner.url });
    t.after(() => { partner.close(); return app.stop(); });

    const { body } = await api(app.base, app.token(3))('POST', '/api/orders', { items: [{ productId: 1, quantity: 1 }] });
    await waitFor(() => app.db.prepare('SELECT delivery_state FROM orders WHERE id = ?').get(body.order.id).delivery_state === 'failed');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(partner.received.length, 1);
    assert.equal(app.db.prepare('SELECT status FROM outbox WHERE order_id = ?').get(body.order.id).status, 'failed');
});

test('backoff roste a má strop', async (t) => {
    const app = await startApp({ RETRY_BASE_MS: '1000', RETRY_MAX_MS: '10000' });
    t.after(() => app.stop());
    const b = app.partner.backoff;
    assert.ok(b(1) >= 1000 && b(1) <= 1200);
    assert.ok(b(3) >= 4000 && b(3) <= 4800);
    assert.ok(b(20) <= 12000);
});
