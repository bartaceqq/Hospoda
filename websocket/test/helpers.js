const http = require('node:http');
const { readConfig } = require('../src/config');
const { createApp } = require('../src/app');
const { issueToken } = require('../src/tables');
const { sign } = require('../src/signature');

const SECRET = 'test-secret-0123456789';

async function startApp(overrides = {}) {
    const config = readConfig({
        DB_PATH: ':memory:', PORT: '0', HOST: '127.0.0.1', QUIET: '1',
        WEBHOOK_SECRET: SECRET, PARTNER_URL: 'http://127.0.0.1:9', RETRY_BASE_MS: '50',
        ...overrides,
    });
    const pubsys = createApp(config);
    const port = await pubsys.listen();
    const base = `http://127.0.0.1:${port}`;
    return { ...pubsys, config, port, base, token: (tableId) => issueToken(pubsys.db, tableId) };
}

function api(base, token) {
    return async (method, path, body) => {
        const res = await fetch(base + path, {
            method,
            headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
            body: body ? JSON.stringify(body) : undefined,
        });
        return { status: res.status, body: await res.json().catch(() => null) };
    };
}

function postWebhook(base, event, secret = SECRET) {
    const body = JSON.stringify(event);
    return fetch(`${base}/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Webhook-Signature': sign(body, secret) },
        body,
    });
}

function statusEvent(orderId, status, version, eventId = crypto.randomUUID()) {
    return {
        eventId, eventType: 'order.status_changed', schemaVersion: 1,
        timestamp: new Date().toISOString(), data: { orderId, status, version },
    };
}

// Falešný partnerský server – vrací kódy ze seznamu a zaznamenává požadavky
function fakePartner(codes) {
    const received = [];
    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
            if (req.url === '/health') return res.end('{}');
            received.push({ url: req.url, body: JSON.parse(body), signature: req.headers['x-webhook-signature'], raw: body });
            res.statusCode = codes.length > 1 ? codes.shift() : codes[0];
            res.end('{}');
        });
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
        resolve({ url: `http://127.0.0.1:${server.address().port}`, received, close: () => server.close() });
    }));
}

async function waitFor(check, timeout = 3000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
        const value = await check();
        if (value) return value;
        await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('waitFor: časový limit vypršel');
}

module.exports = { SECRET, startApp, api, postWebhook, statusEvent, fakePartner, waitFor };
