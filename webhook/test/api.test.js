const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { verify } = require('../src/signature');
const { openDatabase } = require('../src/db');
const {
    SECRET,
    fakeCallbackServer,
    startApp,
    makeOrderEvent,
    makeWaiterCallEvent,
    postSigned,
    waitFor,
} = require('./helpers');

test('kontraktové a vývojářské endpointy', async (t) => {
    const callback = await fakeCallbackServer([200]);
    const app = await startApp({ ALLOWED_CALLBACK_URLS: callback.url });
    t.after(async () => {
        await app.stop();
        await callback.close();
    });

    const event = makeOrderEvent({ callbackUrl: callback.url });

    await t.test('GET /health vrátí ok', async () => {
        const res = await fetch(`${app.base}/health`);
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.ok, true);
        assert.equal(body.service, 'pubsys-webhook');
    });

    await t.test('nepodepsaná objednávka -> 401', async () => {
        assert.equal((await postSigned(app.base, '/order', event, 'jiny-klic')).status, 401);
    });

    await t.test('platná objednávka -> 202, duplicita -> 202 duplicate', async () => {
        const first = await postSigned(app.base, '/order', event);
        assert.equal(first.status, 202);
        assert.equal((await first.json()).duplicate, false);

        const again = await postSigned(app.base, '/order', event);
        assert.equal(again.status, 202);
        assert.equal((await again.json()).duplicate, true);
    });

    await t.test('nepovolená callbackUrl nebo špatný součet -> 400', async () => {
        const bad = makeOrderEvent({ callbackUrl: 'http://evil.example/update' });
        assert.equal((await postSigned(app.base, '/order', bad)).status, 400);

        const badSum = makeOrderEvent({ callbackUrl: callback.url });
        badSum.data.total = 1;
        assert.equal((await postSigned(app.base, '/order', badSum)).status, 400);
    });

    await t.test('POST /waiter-call uloží přivolání', async () => {
        const call = makeWaiterCallEvent({ tableId: 4, reason: 'bill' });
        assert.equal((await postSigned(app.base, '/waiter-call', call)).status, 202);
        const rows = await (await fetch(`${app.base}/waiter-calls`)).json();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].reason, 'bill');
    });

    await t.test('PATCH /orders/:id/status respektuje stavový automat a odešle podepsaný webhook', async () => {
        // Neplatný skok pending -> preparing musí vrátit 409
        const badRes = await fetch(`${app.base}/orders/${event.data.id}/status`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'preparing' }),
        });
        assert.equal(badRes.status, 409);

        // Platný přechod pending -> accepted zvýší verzi na 2 a odešle podepsaný webhook
        const okRes = await fetch(`${app.base}/orders/${event.data.id}/status`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'accepted' }),
        });
        assert.equal(okRes.status, 200);

        await waitFor(() => callback.received.length >= 1);
        const sent = callback.received.at(-1);
        assert.ok(verify(Buffer.from(sent.raw), sent.signature, SECRET));
        assert.equal(sent.body.eventType, 'order.status_changed');
        assert.deepEqual(sent.body.data, { orderId: event.data.id, status: 'accepted', version: 2 });
    });
});

test('vývojářské endpointy jsou v produkci bez DEV_API_TOKEN vypnuté', async (t) => {
    const app = await startApp({ NODE_ENV: 'production', DEV_API_TOKEN: '', STAFF_PIN: '9999' });
    t.after(() => app.stop());
    assert.equal((await fetch(`${app.base}/orders`)).status, 404);
    assert.equal((await fetch(`${app.base}/waiter-calls`)).status, 404);
});

test('existující SQLite databáze se starým schématem bezpečně migruje bez pádu', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pubsys-migrate-'));
    const dbFile = path.join(dir, 'old.db');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    // Vytvoříme původní schéma kostry bez nových sloupců a tabulek
    const legacy = new DatabaseSync(dbFile);
    legacy.exec(`
        CREATE TABLE orders (
            id TEXT PRIMARY KEY, table_id INTEGER NOT NULL, callback_url TEXT NOT NULL,
            status TEXT NOT NULL, version INTEGER NOT NULL, total INTEGER NOT NULL,
            currency TEXT NOT NULL, created_event_id TEXT NOT NULL UNIQUE,
            received_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE order_items (
            id INTEGER PRIMARY KEY, order_id TEXT NOT NULL, product_id INTEGER NOT NULL,
            name TEXT NOT NULL, quantity INTEGER NOT NULL, unit_price INTEGER NOT NULL, note TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE waiter_calls (
            id TEXT PRIMARY KEY, table_id INTEGER NOT NULL, reason TEXT NOT NULL,
            created_at TEXT NOT NULL, received_at TEXT NOT NULL
        );
        CREATE TABLE webhook_log (
            event_id TEXT PRIMARY KEY, order_id TEXT NOT NULL, payload TEXT NOT NULL,
            response_status INTEGER, error TEXT, sent_at TEXT NOT NULL
        );
        INSERT INTO orders VALUES ('ord-old-1', 2, 'http://localhost:3001/update', 'delivered', 6, 6900, 'CZK', 'ev-old-1', '2026-12-08T10:00:00.000Z', '2026-12-08T10:10:00.000Z');
        INSERT INTO waiter_calls VALUES ('wc-old-1', 2, 'service', '2026-12-08T10:05:00.000Z', '2026-12-08T10:05:01.000Z');
    `);
    legacy.close();

    // Otevření přes openDatabase doplní nové sloupce i tabulky bez chyby
    const migrated = openDatabase(dbFile);
    const order = migrated.prepare('SELECT status_changed_at, delivered_at FROM orders WHERE id = ?').get('ord-old-1');
    assert.equal(order.status_changed_at, '2026-12-08T10:10:00.000Z');
    assert.equal(order.delivered_at, '2026-12-08T10:10:00.000Z');
    const call = migrated.prepare('SELECT handled_at FROM waiter_calls WHERE id = ?').get('wc-old-1');
    assert.equal(call.handled_at, null);
    assert.equal(migrated.prepare('SELECT COUNT(*) AS n FROM webhook_outbox').get().n, 0);
    migrated.close();
});
