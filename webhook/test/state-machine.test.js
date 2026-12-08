const test = require('node:test');
const assert = require('node:assert/strict');
const { canTransition, allowedNextStatuses, isFinalStatus } = require('../src/status-machine');
const {
    fakeCallbackServer,
    startApp,
    makeOrderEvent,
    postSigned,
    loginStaff,
    staffFetch,
} = require('./helpers');

test('stavový automat – jednotkové přechody', () => {
    assert.deepEqual(allowedNextStatuses('pending'), ['accepted', 'cancelled']);
    assert.deepEqual(allowedNextStatuses('accepted'), ['preparing', 'cancelled']);
    assert.deepEqual(allowedNextStatuses('preparing'), ['ready', 'cancelled']);
    assert.deepEqual(allowedNextStatuses('ready'), ['delivering']);
    assert.deepEqual(allowedNextStatuses('delivering'), ['delivered']);
    assert.deepEqual(allowedNextStatuses('delivered'), []);
    assert.deepEqual(allowedNextStatuses('cancelled'), []);

    assert.equal(canTransition('pending', 'accepted'), true);
    assert.equal(canTransition('pending', 'preparing'), false);
    assert.equal(canTransition('ready', 'cancelled'), false);
    assert.equal(canTransition('delivering', 'cancelled'), false);
    assert.equal(isFinalStatus('delivered'), true);
    assert.equal(isFinalStatus('cancelled'), true);
    assert.equal(isFinalStatus('preparing'), false);
});

test('stavový automat přes API – platné přechody, verze +1 a 409 pro neplatné', async (t) => {
    const callback = await fakeCallbackServer([200]);
    const app = await startApp({ ALLOWED_CALLBACK_URLS: callback.url });
    t.after(async () => {
        await app.stop();
        await callback.close();
    });

    const { token } = await loginStaff(app.base);
    const order = makeOrderEvent({ callbackUrl: callback.url });
    await postSigned(app.base, '/order', order);

    const setStatus = (id, status) => staffFetch(app.base, token, `/api/staff/orders/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
    });

    // Přeskočení stavu -> 409 { error }
    const skip = await setStatus(order.data.id, 'ready');
    assert.equal(skip.status, 409);
    const skipBody = await skip.json();
    assert.ok(typeof skipBody.error === 'string' && skipBody.error.length > 0);

    // Celý životní cyklus pending -> accepted -> preparing -> ready -> delivering -> delivered
    const pathSteps = ['accepted', 'preparing', 'ready', 'delivering', 'delivered'];
    let expectedVersion = 1;
    for (const next of pathSteps) {
        expectedVersion += 1;
        const res = await setStatus(order.data.id, next);
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.order.status, next);
        assert.equal(body.order.version, expectedVersion);

        // V téže transakci musel vzniknout záznam v outboxu se shodnou verzí
        const outboxRow = app.db.prepare('SELECT version, payload FROM webhook_outbox WHERE event_id = ?').get(body.eventId);
        assert.ok(outboxRow);
        assert.equal(outboxRow.version, expectedVersion);
        assert.equal(JSON.parse(outboxRow.payload).data.status, next);
    }

    // Z konečného stavu delivered už nelze nikam přejít
    assert.equal((await setStatus(order.data.id, 'cancelled')).status, 409);
    assert.equal((await setStatus(order.data.id, 'delivered')).status, 409);

    // Ze stavu ready nelze zrušit
    const order2 = makeOrderEvent({ callbackUrl: callback.url });
    await postSigned(app.base, '/order', order2);
    assert.equal((await setStatus(order2.data.id, 'accepted')).status, 200);
    assert.equal((await setStatus(order2.data.id, 'preparing')).status, 200);
    assert.equal((await setStatus(order2.data.id, 'ready')).status, 200);
    assert.equal((await setStatus(order2.data.id, 'cancelled')).status, 409);

    // Zrušení z preparing je povolené a stav cancelled je konečný
    const order3 = makeOrderEvent({ callbackUrl: callback.url });
    await postSigned(app.base, '/order', order3);
    assert.equal((await setStatus(order3.data.id, 'accepted')).status, 200);
    assert.equal((await setStatus(order3.data.id, 'cancelled')).status, 200);
    assert.equal((await setStatus(order3.data.id, 'preparing')).status, 409);
});
