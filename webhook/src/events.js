// Jednoduchý rozesílač živých aktualizací pro webové rozhraní obsluhy přes Server-Sent Events (SSE).
function createEventHub() {
    const clients = new Set();
    let heartbeat = null;

    function addClient(req, res) {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders?.();

        res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, time: new Date().toISOString() })}\n\n`);
        clients.add(res);

        req.on('close', () => {
            clients.delete(res);
        });
    }

    function broadcast(event, data = {}) {
        const message = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
        for (const res of clients) {
            try {
                res.write(message);
            } catch {
                clients.delete(res);
            }
        }
    }

    function start() {
        if (heartbeat) return;
        heartbeat = setInterval(() => {
            for (const res of clients) {
                try {
                    res.write(': ping\n\n');
                } catch {
                    clients.delete(res);
                }
            }
        }, 25000);
    }

    function close() {
        if (heartbeat) {
            clearInterval(heartbeat);
            heartbeat = null;
        }
        for (const res of clients) {
            try {
                res.end();
            } catch {
                // již zavřeno
            }
        }
        clients.clear();
    }

    return { addClient, broadcast, start, close, size: () => clients.size };
}

module.exports = { createEventHub };
