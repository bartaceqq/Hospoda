const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { readConfig } = require('../src/config');
const { createApp } = require('../src/app');
const { sign, verify } = require('../src/signature');

const SECRET = 'test-secret-0123456789';

test('kostra partnerského serveru', async (t) => {
    // Falešný WebSocket server, který přijímá webhooky
    const received = [];
    const callback = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (c) => { raw += c; });
        req.on('end', () => { received.push({ raw, signature: req.headers['x-webhook-signature'] }); res.end('{}'); });
    });
    await new Promise((r) => callback.listen(0, '127.0.0.1', r));
    const callbackUrl = `http://127.0.0.1:${callback.address().port}/update`;

    const { app } = createApp(readConfig({
        DB_PATH: ':memory:', QUIET: '1', WEBHOOK_SECRET: SECRET, ALLOWED_CALLBACK_URLS: callbackUrl,
    }));
    const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    t.after(() => { server.close(); callback.close(); });

    const event = {
        eventId: crypto.randomUUID(), eventType: 'order.created', schemaVersion: 1, timestamp: new Date().toISOString(),
        data: {
            id: crypto.randomUUID(), tableId: 4, callbackUrl,
            items: [{ productId: 1, name: 'Hovězí burger', quantity: 2, unitPrice: 24900, note: 'Bez cibule' }],
            currency: 'CZK', total: 49800, status: 'pending',
        },
    };
    const post = (body, secret = SECRET) => {
        const raw = JSON.stringify(body);
        return fetch(`${base}/order`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Webhook-Signature': sign(raw, secret) }, body: raw });
    };

    await t.test('nepodepsaná objednávka -> 401', async () => {
        assert.equal((await post(event, 'jiny-klic')).status, 401);
    });

    await t.test('platná objednávka -> 202, duplicita -> 202 duplicate', async () => {
        assert.equal((await post(event)).status, 202);
        const again = await post(event);
        assert.equal(again.status, 202);
        assert.equal((await again.json()).duplicate, true);
    });

    await t.test('nepovolená callbackUrl nebo špatný součet -> 400', async () => {
        const bad = structuredClone(event);
        bad.eventId = crypto.randomUUID(); bad.data.id = crypto.randomUUID();
        bad.data.callbackUrl = 'http://evil.example/update';
        assert.equal((await post(bad)).status, 400);
        bad.data.callbackUrl = callbackUrl; bad.data.total = 1;
        assert.equal((await post(bad)).status, 400);
    });

    await t.test('změna stavu odešle podepsaný webhook se zvýšenou verzí', async () => {
        const res = await fetch(`${base}/orders/${event.data.id}/status`, {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'preparing' }),
        });
        assert.equal(res.status, 200);
        const sent = received.at(-1);
        assert.ok(verify(Buffer.from(sent.raw), sent.signature, SECRET));
        const body = JSON.parse(sent.raw);
        assert.equal(body.eventType, 'order.status_changed');
        assert.deepEqual(body.data, { orderId: event.data.id, status: 'preparing', version: 2 });
    });
});

test('testovací endpointy jsou v produkci bez tokenu vypnuté', async (t) => {
    const { app } = createApp(readConfig({ DB_PATH: ':memory:', QUIET: '1', NODE_ENV: 'production', DEV_API_TOKEN: '' }));
    const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    t.after(() => server.close());
    assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/orders`)).status, 404);
});
