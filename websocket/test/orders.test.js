const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, api, postWebhook, statusEvent } = require('./helpers');

test('objednávky, ceny a webhooky', async (t) => {
    const app = await startApp();
    t.after(() => app.stop());
    const tablet = api(app.base, app.token(4));

    await t.test('bez tokenu nelze objednat', async () => {
        const res = await api(app.base)('POST', '/api/orders', { items: [{ productId: 1, quantity: 1 }] });
        assert.equal(res.status, 401);
    });

    await t.test('backend počítá cenu sám a ignoruje cenu od klienta', async () => {
        const res = await tablet('POST', '/api/orders', {
            items: [{ productId: 1, quantity: 2, unitPrice: 1, note: ' bez pěny ' }, { productId: 3, quantity: 1 }],
            total: 100,
        });
        assert.equal(res.status, 201);
        assert.equal(res.body.order.total, 2 * 6900 + 5900);
        assert.equal(res.body.order.tableId, 4);
        assert.equal(res.body.order.status, 'pending');
        assert.equal(res.body.order.items[0].note, 'bez pěny');
        assert.equal(res.body.order.deliveryState, 'queued');
    });

    await t.test('neplatné množství, vyprodaný produkt a prázdný košík', async () => {
        assert.equal((await tablet('POST', '/api/orders', { items: [{ productId: 1, quantity: 0 }] })).status, 400);
        assert.equal((await tablet('POST', '/api/orders', { items: [{ productId: 1, quantity: 1.5 }] })).status, 400);
        assert.equal((await tablet('POST', '/api/orders', { items: [{ productId: 9999, quantity: 1 }] })).status, 400);
        assert.equal((await tablet('POST', '/api/orders', { items: [] })).status, 400);
        const duck = app.db.prepare("SELECT id FROM products WHERE name = 'Pečená kachna'").get().id;
        const res = await tablet('POST', '/api/orders', { items: [{ productId: duck, quantity: 1 }] });
        assert.equal(res.status, 409);
        assert.equal(res.body.error.code, 'product_unavailable');
    });

    await t.test('stejné clientRequestId nevytvoří druhou objednávku', async () => {
        const body = { clientRequestId: 'abc-123', items: [{ productId: 2, quantity: 1 }] };
        const a = await tablet('POST', '/api/orders', body);
        const b = await tablet('POST', '/api/orders', body);
        assert.equal(a.status, 201);
        assert.equal(b.status, 200);
        assert.equal(a.body.order.id, b.body.order.id);
    });

    await t.test('webhook: neplatný podpis je odmítnut', async () => {
        const { body } = await tablet('POST', '/api/orders', { items: [{ productId: 1, quantity: 1 }] });
        const res = await postWebhook(app.base, statusEvent(body.order.id, 'accepted', 2), 'spatny-klic');
        assert.equal(res.status, 401);
    });

    await t.test('webhook: deduplikace a verzování', async () => {
        const { body } = await tablet('POST', '/api/orders', { items: [{ productId: 1, quantity: 1 }] });
        const id = body.order.id;

        const preparing = statusEvent(id, 'preparing', 3);
        assert.equal((await (await postWebhook(app.base, preparing)).json()).result, 'applied');
        // stejná událost podruhé
        assert.equal((await (await postWebhook(app.base, preparing)).json()).result, 'duplicate');
        // starší událost dorazí pozdě
        const late = await (await postWebhook(app.base, statusEvent(id, 'accepted', 2))).json();
        assert.equal(late.result, 'stale');
        assert.equal(late.status, 'preparing');

        const history = app.db.prepare('SELECT COUNT(*) AS n FROM order_status_history WHERE order_id = ?').get(id).n;
        assert.equal(history, 2); // pending + preparing
        const order = (await tablet('GET', '/api/orders')).body.orders.find((o) => o.id === id);
        assert.equal(order.status, 'preparing');
        assert.equal(order.version, 3);
        assert.equal(order.deliveryState, 'delivered');
    });

    await t.test('webhook: neznámá objednávka a nevalidní data', async () => {
        assert.equal((await postWebhook(app.base, statusEvent('neexistuje-123', 'ready', 2))).status, 404);
        assert.equal((await postWebhook(app.base, statusEvent('neexistuje-123', 'hotovo', 2))).status, 400);
    });

    await t.test('zákazník vidí jen objednávky svého stolu', async () => {
        const other = api(app.base, app.token(5));
        assert.equal((await other('GET', '/api/orders')).body.orders.length, 0);
        assert.ok((await tablet('GET', '/api/orders')).body.orders.length > 0);
    });

    await t.test('přivolání obsluhy má ochrannou lhůtu', async () => {
        assert.equal((await tablet('POST', '/api/waiter-calls', { reason: 'bill' })).status, 201);
        assert.equal((await tablet('POST', '/api/waiter-calls', { reason: 'bill' })).status, 429);
        assert.equal((await tablet('POST', '/api/waiter-calls', { reason: 'pivo' })).status, 400);
    });
});
