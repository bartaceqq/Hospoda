const crypto = require('node:crypto');
const http = require('node:http');
const { readConfig } = require('../src/config');
const { createApp } = require('../src/app');
const { sign } = require('../src/signature');

const SECRET = 'test-secret-0123456789';
const PIN = '4242';

// Falešný WebSocket server pro příjem odchozích webhooků
async function fakeCallbackServer(handlerOrStatuses = [200]) {
    const received = [];
    const queue = Array.isArray(handlerOrStatuses) ? [...handlerOrStatuses] : null;

    const server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (chunk) => { raw += chunk; });
        req.on('end', () => {
            let body = null;
            try { body = JSON.parse(raw); } catch { body = null; }
            const entry = {
                url: req.url,
                raw,
                body,
                signature: req.headers['x-webhook-signature'],
                eventIdHeader: req.headers['x-event-id'],
            };
            received.push(entry);

            if (typeof handlerOrStatuses === 'function') {
                handlerOrStatuses(entry, res);
                return;
            }
            const status = queue.length > 1 ? queue.shift() : (queue[0] ?? 200);
            res.writeHead(status, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ result: status >= 200 && status < 300 ? 'applied' : 'error' }));
        });
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}/update`;
    const close = () => new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
    });

    return { server, url, received, close };
}

async function startApp(overrides = {}) {
    const config = readConfig({
        HOST: '127.0.0.1',
        PORT: '0',
        DB_PATH: ':memory:',
        QUIET: '1',
        DISCOVERY: '0',
        WEBHOOK_SECRET: SECRET,
        STAFF_PIN: PIN,
        RETRY_BASE_MS: '30',
        RETRY_MAX_MS: '200',
        DELIVERY_POLL_MS: '25',
        WEBHOOK_TIMEOUT_MS: '1000',
        ...overrides,
    });
    const instance = createApp(config);
    const port = await instance.listen();
    return {
        ...instance,
        config,
        base: `http://127.0.0.1:${port}`,
    };
}

function makeOrderEvent({ callbackUrl, tableId = 4, items = null, id = crypto.randomUUID(), eventId = crypto.randomUUID() } = {}) {
    const orderItems = items || [
        { productId: 28, name: 'Hovězí burger', quantity: 2, unitPrice: 24900, note: 'Bez cibule' },
    ];
    const total = orderItems.reduce((sum, i) => sum + i.quantity * i.unitPrice, 0);
    return {
        eventId,
        eventType: 'order.created',
        schemaVersion: 1,
        timestamp: new Date().toISOString(),
        data: {
            id,
            tableId,
            callbackUrl,
            items: orderItems,
            currency: 'CZK',
            total,
            status: 'pending',
        },
    };
}

function makeWaiterCallEvent({ tableId = 4, reason = 'service', id = crypto.randomUUID(), eventId = crypto.randomUUID() } = {}) {
    return {
        eventId,
        eventType: 'waiter.called',
        schemaVersion: 1,
        timestamp: new Date().toISOString(),
        data: {
            id,
            tableId,
            reason,
            createdAt: new Date().toISOString(),
        },
    };
}

function postSigned(base, path, body, secret = SECRET) {
    const raw = JSON.stringify(body);
    return fetch(`${base}${path}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Webhook-Signature': sign(raw, secret),
            'X-Event-Id': body.eventId || '',
        },
        body: raw,
    });
}

async function loginStaff(base, pin = PIN) {
    const res = await fetch(`${base}/api/staff/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin }),
    });
    const body = await res.json();
    return { status: res.status, body, token: body.token };
}

function staffFetch(base, token, path, options = {}) {
    return fetch(`${base}${path}`, {
        ...options,
        headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(options.headers || {}),
        },
    });
}

async function waitFor(fn, timeoutMs = 3000, stepMs = 20) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const value = await fn();
        if (value) return value;
        await new Promise((r) => setTimeout(r, stepMs));
    }
    throw new Error('Vypršel čas čekání v testu (waitFor)');
}

module.exports = {
    SECRET,
    PIN,
    fakeCallbackServer,
    startApp,
    makeOrderEvent,
    makeWaiterCallEvent,
    postSigned,
    loginStaff,
    staffFetch,
    waitFor,
};
