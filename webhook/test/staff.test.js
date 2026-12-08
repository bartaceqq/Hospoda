const test = require('node:test');
const assert = require('node:assert/strict');
const { getItemStation, estimatePreparationMinutes } = require('../src/kitchen');
const {
    PIN,
    fakeCallbackServer,
    startApp,
    makeOrderEvent,
    makeWaiterCallEvent,
    postSigned,
    loginStaff,
    staffFetch,
    waitFor,
} = require('./helpers');

test('autentizace obsluhy – ochrana /api/staff/*, přihlášení, limit PIN pokusů a odhlášení', async (t) => {
    const app = await startApp({ PIN_MAX_ATTEMPTS: '3', PIN_WINDOW_MS: '60000' });
    t.after(() => app.stop());

    // Bez tokenu -> 401
    assert.equal((await fetch(`${app.base}/api/staff/orders`)).status, 401);
    assert.equal((await fetch(`${app.base}/api/staff/stats`)).status, 401);
    assert.equal((await staffFetch(app.base, 'neplatny-token', '/api/staff/orders')).status, 401);

    // 3 špatné pokusy -> 401, 4. pokus -> 429
    assert.equal((await loginStaff(app.base, '0000')).status, 401);
    assert.equal((await loginStaff(app.base, '1111')).status, 401);
    assert.equal((await loginStaff(app.base, '2222')).status, 401);
    const locked = await loginStaff(app.base, PIN);
    assert.equal(locked.status, 429);
    assert.ok(locked.body.retryAfterSec >= 1);

    // Nová instance s čistým limitem: platné přihlášení + odhlášení
    const app2 = await startApp();
    t.after(() => app2.stop());

    const ok = await loginStaff(app2.base, PIN);
    assert.equal(ok.status, 200);
    assert.ok(ok.token && ok.token.length >= 32);

    assert.equal((await staffFetch(app2.base, ok.token, '/api/staff/session')).status, 200);
    assert.equal((await staffFetch(app2.base, ok.token, '/api/staff/orders')).status, 200);

    // Odhlášení zneplatní token
    assert.equal((await staffFetch(app2.base, ok.token, '/api/staff/logout', { method: 'POST' })).status, 200);
    assert.equal((await staffFetch(app2.base, ok.token, '/api/staff/orders')).status, 401);
});

test('rozdělení bar/kuchyně, prioritní řazení, přivolání a statistiky', async (t) => {
    assert.equal(getItemStation(1), 'bar');    // Pilsner Urquell
    assert.equal(getItemStation(14), 'bar');   // Čaj z čerstvé máty
    assert.equal(getItemStation(15), 'kitchen'); // Nakládaný hermelín
    assert.equal(getItemStation(28), 'kitchen'); // Hovězí burger
    assert.ok(estimatePreparationMinutes([{ productId: 28, quantity: 1 }]) >= 15);
    assert.ok(estimatePreparationMinutes([{ productId: 1, quantity: 2 }]) <= 4);

    const callback = await fakeCallbackServer([200]);
    const app = await startApp({ ALLOWED_CALLBACK_URLS: callback.url, WAIT_THRESHOLD_MIN: '5' });
    t.after(async () => {
        await app.stop();
        await callback.close();
    });

    const { token } = await loginStaff(app.base);

    // Objednávka 1 (stůl 1): jen bar (pivo) – doručíme ji
    const ordDelivered = makeOrderEvent({
        callbackUrl: callback.url,
        tableId: 1,
        items: [{ productId: 1, name: 'Pilsner Urquell 12°', quantity: 3, unitPrice: 6900, note: '' }],
    });
    await postSigned(app.base, '/order', ordDelivered);
    for (const s of ['accepted', 'preparing', 'ready', 'delivering', 'delivered']) {
        assert.equal((await staffFetch(app.base, token, `/api/staff/orders/${ordDelivered.data.id}/status`, {
            method: 'PATCH',
            body: JSON.stringify({ status: s }),
        })).status, 200);
    }

    // Objednávka 2 (stůl 2): kuchyně (burger) – zůstane accepted a nastavíme starý čas -> isOverdue = true
    const ordOverdue = makeOrderEvent({
        callbackUrl: callback.url,
        tableId: 2,
        items: [{ productId: 28, name: 'Hovězí burger', quantity: 1, unitPrice: 24900, note: 'Medium' }],
    });
    await postSigned(app.base, '/order', ordOverdue);
    await staffFetch(app.base, token, `/api/staff/orders/${ordOverdue.data.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'accepted' }),
    });
    const twentyMinAgo = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    app.db.prepare('UPDATE orders SET received_at = ?, status_changed_at = ? WHERE id = ?')
        .run(twentyMinAgo, twentyMinAgo, ordOverdue.data.id);

    // Objednávka 3 (stůl 3): smíšená (pivo + řízek) – stůl chce platit (bill call)
    const ordBill = makeOrderEvent({
        callbackUrl: callback.url,
        tableId: 3,
        items: [
            { productId: 1, name: 'Pilsner Urquell 12°', quantity: 2, unitPrice: 6900, note: '' },
            { productId: 24, name: 'Smažený řízek', quantity: 1, unitPrice: 24900, note: 'Bez citronu' },
        ],
    });
    await postSigned(app.base, '/order', ordBill);

    // Objednávka 4 (stůl 4): zrušená (nesmí se započítat do tržeb ani topItems)
    const ordCancelled = makeOrderEvent({
        callbackUrl: callback.url,
        tableId: 4,
        items: [{ productId: 22, name: 'Svíčková na smetaně', quantity: 5, unitPrice: 26900, note: '' }],
    });
    await postSigned(app.base, '/order', ordCancelled);
    await staffFetch(app.base, token, `/api/staff/orders/${ordCancelled.data.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'cancelled' }),
    });

    // Přivolání obsluhy: stůl 3 chce platit
    const billCall = makeWaiterCallEvent({ tableId: 3, reason: 'bill' });
    await postSigned(app.base, '/waiter-call', billCall);

    // Filtr stanic: bar vs kitchen
    const barRes = await (await staffFetch(app.base, token, '/api/staff/orders?station=bar&includeFinished=0')).json();
    assert.deepEqual(barRes.orders.map((o) => o.id), [ordBill.data.id]);

    const kitchenRes = await (await staffFetch(app.base, token, '/api/staff/orders?station=kitchen&includeFinished=0')).json();
    assert.equal(kitchenRes.orders.length, 2);
    // První musí být dlouho čekající objednávka (isOverdue), druhá objednávka se stolem volajícím účet
    assert.equal(kitchenRes.orders[0].id, ordOverdue.data.id);
    assert.equal(kitchenRes.orders[0].isOverdue, true);
    assert.equal(kitchenRes.orders[1].id, ordBill.data.id);
    assert.equal(kitchenRes.orders[1].activeCall, 'bill');
    assert.equal(kitchenRes.orders[1].priority, 'urgent');

    // Vyřízení přivolání
    const callsBefore = await (await staffFetch(app.base, token, '/api/staff/waiter-calls?status=open')).json();
    assert.equal(callsBefore.calls.length, 1);
    const handleRes = await staffFetch(app.base, token, `/api/staff/waiter-calls/${billCall.data.id}/handle`, { method: 'POST' });
    assert.equal(handleRes.status, 200);
    assert.ok((await handleRes.json()).call.handledAt);

    const callsAfter = await (await staffFetch(app.base, token, '/api/staff/waiter-calls?status=open')).json();
    assert.equal(callsAfter.calls.length, 0);

    // Počkáme na doručení webhooků a ověříme statistiky
    await waitFor(() => app.db.prepare("SELECT COUNT(*) AS n FROM webhook_outbox WHERE status = 'pending'").get().n === 0);

    const stats = await (await staffFetch(app.base, token, '/api/staff/stats')).json();
    // Tržba dnes = JEN doručená objednávka (3 × 6900 = 20700 haléřů)
    assert.equal(stats.revenueToday, 20700);
    assert.equal(stats.deliveredTodayCount, 1);
    assert.equal(stats.countsByStatus.delivered, 1);
    assert.equal(stats.countsByStatus.accepted, 1);
    assert.equal(stats.countsByStatus.pending, 1);
    assert.equal(stats.countsByStatus.cancelled, 1);
    assert.equal(stats.topItems[0].name, 'Pilsner Urquell 12°');
    assert.equal(stats.topItems[0].quantity, 5); // 3 (delivered) + 2 (pending); cancelled svíčková se nepočítá
    assert.equal(stats.topItems.some((i) => i.name === 'Svíčková na smetaně'), false);
    assert.ok(typeof stats.avgDeliverySeconds === 'number' && stats.avgDeliverySeconds >= 0);
    assert.equal(stats.webhooks.failed, 0);
    assert.equal(stats.webhooks.pending, 0);
    assert.ok(stats.webhooks.delivered >= 6);
    assert.equal(stats.openWaiterCalls, 0);
});

test('webové rozhraní a lokální fonty jsou dostupné na /', async (t) => {
    const app = await startApp();
    t.after(() => app.stop());

    const htmlRes = await fetch(`${app.base}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /PubSys/);

    const fontRes = await fetch(`${app.base}/fonts/barlow-condensed/600.css`);
    assert.equal(fontRes.status, 200);
});

test('ve vývoji bez STAFF_PIN se vygeneruje PIN a SSE stream posílá živé události', async (t) => {
    const callback = await fakeCallbackServer([200]);
    const app = await startApp({ STAFF_PIN: '', ALLOWED_CALLBACK_URLS: callback.url });
    t.after(async () => {
        await app.stop();
        await callback.close();
    });

    assert.equal(app.pinGenerated, true);
    assert.match(app.staffPin, /^\d{4}$/);

    const login = await loginStaff(app.base, app.staffPin);
    assert.equal(login.status, 200);

    const controller = new AbortController();
    const sseRes = await fetch(`${app.base}/api/staff/events`, {
        headers: { Authorization: `Bearer ${login.token}` },
        signal: controller.signal,
    });
    assert.equal(sseRes.status, 200);

    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    let text = '';

    // Přečteme úvodní událost connected
    const first = await reader.read();
    text += decoder.decode(first.value, { stream: true });
    assert.match(text, /event: connected/);

    // Pošleme novou objednávku a ověříme, že SSE doručí order.created
    const order = makeOrderEvent({ callbackUrl: callback.url, tableId: 7 });
    await postSigned(app.base, '/order', order);

    const second = await reader.read();
    text += decoder.decode(second.value, { stream: true });
    assert.match(text, /event: order\.created/);
    assert.match(text, new RegExp(order.data.id));

    controller.abort();
    await reader.cancel().catch(() => {});
});
