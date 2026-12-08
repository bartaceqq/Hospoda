const { WebSocketServer } = require('ws');
const { findTableByToken, currentVisitId } = require('./tables');
const { listVisitOrders } = require('./orders');

const AUTH_TIMEOUT_MS = 5000;
const MAX_MESSAGE_BYTES = 4096;

// Připojí WebSocket server ke stejnému HTTP serveru jako Express (cesta /ws).
// "Místnosti" si děláme sami: tableId -> Set připojených tabletů.
function createSocketHub({ server, db, config, log, getPartnerStatus }) {
    const wss = new WebSocketServer({ server, path: '/ws', maxPayload: MAX_MESSAGE_BYTES });
    const tableConnections = new Map();

    function send(ws, type, data) {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type, data }));
    }

    function sendError(ws, code, message) {
        send(ws, 'error', { code, message });
    }

    function join(ws, tableId) {
        if (!tableConnections.has(tableId)) tableConnections.set(tableId, new Set());
        tableConnections.get(tableId).add(ws);
    }

    function leave(ws) {
        const set = tableConnections.get(ws.tableId);
        if (!set) return;
        set.delete(ws);
        if (set.size === 0) tableConnections.delete(ws.tableId);
    }

    function sendSnapshot(ws) {
        const visitId = currentVisitId(db, ws.tableId);
        ws.visitId = visitId;
        const { orders, totalSpent } = listVisitOrders(db, visitId);
        send(ws, 'orders.snapshot', { tableId: ws.tableId, visitId, orders, totalSpent, partner: getPartnerStatus() });
    }

    function authenticate(ws, data) {
        if (ws.tableId) return sendError(ws, 'already_authenticated', 'Spojení už je přihlášené.');

        const table = findTableByToken(db, data?.token);
        if (!table) {
            sendError(ws, 'unauthorized', 'Tablet není přiřazen k žádnému stolu. Požádejte obsluhu.');
            return ws.close(4001, 'unauthorized');
        }

        clearTimeout(ws.authTimer);
        ws.tableId = table.id;
        join(ws, table.id);
        send(ws, 'session.authenticated', { tableId: table.id, tableName: table.name });
        // Po (znovu)připojení vždy pošleme kompletní aktuální stav – klient nic nedopočítává
        sendSnapshot(ws);
        log(`[ws] tablet připojen ke stolu ${table.id} (${tableConnections.get(table.id).size} spojení)`);
    }

    function onMessage(ws, raw) {
        let message;
        try {
            message = JSON.parse(raw);
        } catch {
            return sendError(ws, 'invalid_json', 'Zpráva není platný JSON.');
        }

        if (message?.type === 'session.authenticate') return authenticate(ws, message.data);

        if (!ws.tableId) {
            sendError(ws, 'unauthorized', 'Nejdříve je nutné přihlášení (session.authenticate).');
            return ws.close(4001, 'unauthorized');
        }

        switch (message.type) {
            case 'ping':
                return send(ws, 'pong', { time: Date.now() });
            case 'orders.sync':
                return sendSnapshot(ws);
            default:
                return sendError(ws, 'unknown_type', `Neznámý typ zprávy: ${message.type}`);
        }
    }

    wss.on('connection', (ws) => {
        ws.isAlive = true;
        ws.tableId = null;

        // Kdo se do 5 s nepřihlásí, toho odpojíme
        ws.authTimer = setTimeout(() => {
            if (!ws.tableId) ws.close(4001, 'authentication timeout');
        }, AUTH_TIMEOUT_MS);

        ws.on('pong', () => { ws.isAlive = true; });
        ws.on('message', (raw) => onMessage(ws, raw));
        ws.on('close', () => {
            clearTimeout(ws.authTimer);
            leave(ws);
        });
        ws.on('error', (err) => log(`[ws] chyba: ${err.message}`));
    });

    // Heartbeat: protokolový ping každých 30 s. Kdo neodpoví pongem, je mrtvé spojení.
    const heartbeat = setInterval(() => {
        for (const ws of wss.clients) {
            if (!ws.isAlive) {
                ws.terminate();
                continue;
            }
            ws.isAlive = false;
            ws.ping();
        }
    }, config.heartbeatMs);

    wss.on('close', () => clearInterval(heartbeat));

    // Odeslání zprávy POUZE tabletům daného stolu
    function sendToTable(tableId, type, data) {
        const set = tableConnections.get(tableId);
        if (!set) return 0;
        for (const ws of set) send(ws, type, data);
        return set.size;
    }

    function broadcast(type, data) {
        for (const set of tableConnections.values()) {
            for (const ws of set) send(ws, type, data);
        }
    }

    // Po uzavření návštěvy dostanou tablety stolu čistý snapshot
    function resyncTable(tableId) {
        const set = tableConnections.get(tableId);
        if (!set) return;
        for (const ws of set) {
            send(ws, 'session.visit_closed', { tableId });
            sendSnapshot(ws);
        }
    }

    function close() {
        clearInterval(heartbeat);
        for (const ws of wss.clients) ws.terminate();
        wss.close();
    }

    return { sendToTable, broadcast, resyncTable, close, tableConnections };
}

module.exports = { createSocketHub };
