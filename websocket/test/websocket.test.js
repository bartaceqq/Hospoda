const test = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { startApp, api, postWebhook, statusEvent } = require('./helpers');

function connect(base) {
    const ws = new WebSocket(base.replace('http', 'ws') + '/ws');
    ws.inbox = [];
    ws.on('message', (raw) => ws.inbox.push(JSON.parse(raw)));
    ws.next = (type, where = () => true, timeout = 2000) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`nepřišla zpráva ${type}`)), timeout);
        const check = () => {
            const i = ws.inbox.findIndex((m) => m.type === type && where(m.data));
            if (i >= 0) {
                clearTimeout(timer);
                ws.off('message', check);
                resolve(ws.inbox.splice(i, 1)[0]);
            }
        };
        ws.on('message', check);
        check();
    });
    return new Promise((resolve) => ws.on('open', () => resolve(ws)));
}

test('WebSocket: autorizace, snapshot a izolace stolů', async (t) => {
    const app = await startApp();
    t.after(() => app.stop());
    const tokenA = app.token(1);
    const tokenB = app.token(2);

    await t.test('neplatný token spojení ukončí', async () => {
        const ws = await connect(app.base);
        const closed = new Promise((r) => ws.on('close', (code) => r(code)));
        ws.send(JSON.stringify({ type: 'session.authenticate', data: { token: 'x'.repeat(32) } }));
        assert.equal((await ws.next('error')).data.code, 'unauthorized');
        assert.equal(await closed, 4001);
    });

    await t.test('bez přihlášení nelze nic dělat', async () => {
        const ws = await connect(app.base);
        ws.send(JSON.stringify({ type: 'orders.sync' }));
        assert.equal((await ws.next('error')).data.code, 'unauthorized');
    });

    const a = await connect(app.base);
    const b = await connect(app.base);
    t.after(() => { a.close(); b.close(); });
    a.send(JSON.stringify({ type: 'session.authenticate', data: { token: tokenA } }));
    b.send(JSON.stringify({ type: 'session.authenticate', data: { token: tokenB } }));

    await t.test('po přihlášení přijde session.authenticated a orders.snapshot', async () => {
        assert.equal((await a.next('session.authenticated')).data.tableId, 1);
        assert.deepEqual((await a.next('orders.snapshot')).data.orders, []);
        assert.equal((await b.next('session.authenticated')).data.tableId, 2);
        await b.next('orders.snapshot');
    });

    await t.test('order.created a order.updated dostane jen správný stůl', async () => {
        const { body } = await api(app.base, tokenA)('POST', '/api/orders', { items: [{ productId: 1, quantity: 1 }] });
        assert.equal((await a.next('order.created')).data.order.id, body.order.id);

        await postWebhook(app.base, statusEvent(body.order.id, 'delivering', 5));
        // (může přijít i order.updated o technickém stavu předání – partner v testu neběží)
        const update = await a.next('order.updated', (d) => d.status === 'delivering');
        assert.equal(update.data.status, 'delivering');
        assert.equal(update.data.version, 5);
        assert.equal(update.data.tableId, 1);

        await new Promise((r) => setTimeout(r, 150));
        assert.ok(!b.inbox.some((m) => m.type.startsWith('order.')), 'stůl 2 nesmí dostat cizí objednávku');
    });

    await t.test('po znovupřipojení přijde aktuální stav', async () => {
        const again = await connect(app.base);
        again.send(JSON.stringify({ type: 'session.authenticate', data: { token: tokenA } }));
        const snapshot = await again.next('orders.snapshot');
        assert.equal(snapshot.data.orders.length, 1);
        assert.equal(snapshot.data.orders[0].status, 'delivering');
        assert.equal(snapshot.data.totalSpent, 6900);
        again.close();
    });

    await t.test('aplikační ping/pong', async () => {
        a.send(JSON.stringify({ type: 'ping' }));
        await a.next('pong');
    });
});
