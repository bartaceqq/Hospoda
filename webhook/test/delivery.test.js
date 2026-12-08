const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { verify } = require('../src/signature');
const {
    SECRET,
    fakeCallbackServer,
    startApp,
    makeOrderEvent,
    postSigned,
    loginStaff,
    staffFetch,
    waitFor,
} = require('./helpers');

test('opakované doručení při 503 posílá přesně stejné eventId a tělo a loguje každý pokus', async (t) => {
    const callback = await fakeCallbackServer([503, 503, 200]);
    const app = await startApp({ ALLOWED_CALLBACK_URLS: callback.url });
    t.after(async () => {
        await app.stop();
        await callback.close();
    });

    const { token } = await loginStaff(app.base);
    const order = makeOrderEvent({ callbackUrl: callback.url });
    await postSigned(app.base, '/order', order);

    const res = await staffFetch(app.base, token, `/api/staff/orders/${order.data.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'accepted' }),
    });
    const { eventId } = await res.json();

    await waitFor(() => {
        const row = app.db.prepare('SELECT status FROM webhook_outbox WHERE event_id = ?').get(eventId);
        return row?.status === 'delivered';
    });

    assert.equal(callback.received.length, 3);
    assert.equal(new Set(callback.received.map((r) => r.body.eventId)).size, 1, 'eventId musí být u všech pokusů shodné');
    assert.equal(new Set(callback.received.map((r) => r.raw)).size, 1, 'surové tělo musí být shodné');
    assert.equal(callback.received[0].body.eventId, eventId);
    assert.ok(callback.received.every((r) => verify(Buffer.from(r.raw), r.signature, SECRET)));

    const attempts = app.db.prepare('SELECT attempt, response_status FROM webhook_attempts WHERE event_id = ? ORDER BY attempt').all(eventId);
    assert.deepEqual(
        attempts.map((a) => [a.attempt, a.response_status]),
        [[1, 503], [2, 503], [3, 200]],
    );
});

test('trvalá chyba (400/401/403/404/422) se neopakuje, ale lze ji ručně zopakovat', async (t) => {
    for (const permanentCode of [400, 401, 403, 404, 422]) {
        const callback = await fakeCallbackServer([permanentCode, 200]);
        const app = await startApp({ ALLOWED_CALLBACK_URLS: callback.url });

        try {
            const { token } = await loginStaff(app.base);
            const order = makeOrderEvent({ callbackUrl: callback.url });
            await postSigned(app.base, '/order', order);

            const res = await staffFetch(app.base, token, `/api/staff/orders/${order.data.id}/status`, {
                method: 'PATCH',
                body: JSON.stringify({ status: 'accepted' }),
            });
            const { eventId } = await res.json();

            await waitFor(() => app.db.prepare('SELECT status FROM webhook_outbox WHERE event_id = ?').get(eventId)?.status === 'failed');
            await new Promise((r) => setTimeout(r, 120));
            assert.equal(callback.received.length, 1, `HTTP ${permanentCode} se nesmí automaticky opakovat`);

            // Ruční opakování přes staff API doručí událost se stejným eventId
            const retryRes = await staffFetch(app.base, token, `/api/staff/webhooks/${eventId}/retry`, { method: 'POST' });
            assert.equal(retryRes.status, 200);

            await waitFor(() => app.db.prepare('SELECT status FROM webhook_outbox WHERE event_id = ?').get(eventId)?.status === 'delivered');
            assert.equal(callback.received.length, 2);
            assert.equal(callback.received[0].body.eventId, callback.received[1].body.eventId);
        } finally {
            await app.stop();
            await callback.close();
        }
    }
});

test('dočasné chyby 408 a 429 se opakují', async (t) => {
    const callback = await fakeCallbackServer([408, 429, 200]);
    const app = await startApp({ ALLOWED_CALLBACK_URLS: callback.url });
    t.after(async () => {
        await app.stop();
        await callback.close();
    });

    const { token } = await loginStaff(app.base);
    const order = makeOrderEvent({ callbackUrl: callback.url });
    await postSigned(app.base, '/order', order);

    const { eventId } = await (await staffFetch(app.base, token, `/api/staff/orders/${order.data.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'accepted' }),
    })).json();

    await waitFor(() => app.db.prepare('SELECT status FROM webhook_outbox WHERE event_id = ?').get(eventId)?.status === 'delivered');
    assert.equal(callback.received.length, 3);
});

test('události jedné objednávky se doručují striktně v pořadí verzí', async (t) => {
    let v2FailsLeft = 2;
    const deliveredVersions = [];

    const callback = await fakeCallbackServer((entry, res) => {
        const version = entry.body.data.version;
        if (version === 2 && v2FailsLeft > 0) {
            v2FailsLeft -= 1;
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end('{}');
            return;
        }
        deliveredVersions.push(version);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"result":"applied"}');
    });

    const app = await startApp({ ALLOWED_CALLBACK_URLS: callback.url });
    t.after(async () => {
        await app.stop();
        await callback.close();
    });

    const { token } = await loginStaff(app.base);
    const order = makeOrderEvent({ callbackUrl: callback.url });
    await postSigned(app.base, '/order', order);

    // Rychle za sebou uděláme 3 změny stavu (v2, v3, v4), zatímco v2 zpočátku padá na 503
    for (const status of ['accepted', 'preparing', 'ready']) {
        const res = await staffFetch(app.base, token, `/api/staff/orders/${order.data.id}/status`, {
            method: 'PATCH',
            body: JSON.stringify({ status }),
        });
        assert.equal(res.status, 200);
    }

    await waitFor(() => deliveredVersions.length === 3);
    assert.deepEqual(deliveredVersions, [2, 3, 4], 'verze musí být doručeny přísně v pořadí 2, 3, 4');

    // Ani v pokusech se nesměla objevit verze 3 před úspěšným doručením verze 2
    const attemptVersions = callback.received.map((r) => r.body.data.version);
    assert.deepEqual(attemptVersions, [2, 2, 2, 3, 4]);
});

test('outbox přežije restart serveru a dokončí doručení', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pubsys-restart-'));
    const dbFile = path.join(dir, 'persist.db');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    // 1. První spuštění: cílový server vrací 503, událost zůstane pending v SQLite
    const failingServer = await fakeCallbackServer([503]);
    const app1 = await startApp({
        DB_PATH: dbFile,
        ALLOWED_CALLBACK_URLS: failingServer.url,
        RETRY_BASE_MS: '10000',
        DELIVERY_POLL_MS: '100',
    });

    const { token } = await loginStaff(app1.base);
    const order = makeOrderEvent({ callbackUrl: failingServer.url });
    await postSigned(app1.base, '/order', order);
    const { eventId } = await (await staffFetch(app1.base, token, `/api/staff/orders/${order.data.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'accepted' }),
    })).json();

    await waitFor(() => failingServer.received.length >= 1);
    const originalEventId = failingServer.received[0].body.eventId;

    // Upravíme next_attempt_at do minulosti a simulujeme pád/restart serveru
    app1.db.prepare('UPDATE webhook_outbox SET next_attempt_at = ? WHERE event_id = ?').run(Date.now() - 1000, eventId);
    await app1.stop();
    await failingServer.close();

    // 2. Na stejném portu znovu pustíme zdravý callback server a nový proces aplikace nad stejnou DB
    const port = Number(new URL(failingServer.url).port);
    const receivedAfterRestart = [];
    const okServer = require('node:http').createServer((req, res) => {
        let raw = '';
        req.on('data', (c) => { raw += c; });
        req.on('end', () => {
            receivedAfterRestart.push(JSON.parse(raw));
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end('{"result":"applied"}');
        });
    });
    await new Promise((resolve) => okServer.listen(port, '127.0.0.1', resolve));

    const app2 = await startApp({
        DB_PATH: dbFile,
        ALLOWED_CALLBACK_URLS: failingServer.url,
        DELIVERY_POLL_MS: '25',
    });
    t.after(async () => {
        await app2.stop();
        await new Promise((resolve) => { okServer.close(() => resolve()); okServer.closeAllConnections?.(); });
    });

    await waitFor(() => app2.db.prepare('SELECT status FROM webhook_outbox WHERE event_id = ?').get(eventId)?.status === 'delivered');
    assert.equal(receivedAfterRestart.length, 1);
    assert.equal(receivedAfterRestart[0].eventId, originalEventId);
});

test('exponenciální backoff roste od 2 s a nepřekročí 5 minut', async (t) => {
    const app = await startApp({ RETRY_BASE_MS: '2000', RETRY_MAX_MS: '300000' });
    t.after(() => app.stop());

    const b = app.delivery.backoff;
    assert.ok(b(1) >= 2000 && b(1) <= 2400);
    assert.ok(b(2) >= 4000 && b(2) <= 4800);
    assert.ok(b(3) >= 8000 && b(3) <= 9600);
    assert.ok(b(20) <= 300000);
});
