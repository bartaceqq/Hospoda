// WebSocket klient s autorizací, heartbeatem a automatickým znovupřipojením.
const PING_EVERY_MS = 25000;   // aplikační ping (prohlížeč neumí poslat protokolový ping)
const PONG_TIMEOUT_MS = 10000; // když do 10 s nepřijde pong, spojení považujeme za mrtvé
const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 15000;

export function createSocket({ token, onMessage, onStateChange, onUnauthorized }) {
    let ws = null;
    let attempt = 0;
    let pingTimer = null;
    let pongTimer = null;
    let retryTimer = null;
    let stopped = false;

    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;

    function send(type, data) {
        if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type, data }));
    }

    function connect() {
        clearTimeout(retryTimer);
        onStateChange(attempt === 0 ? 'connecting' : 'reconnecting');
        ws = new WebSocket(url);

        ws.addEventListener('open', () => {
            // První zpráva je vždy přihlášení tabletu tokenem
            send('session.authenticate', { token });
        });

        ws.addEventListener('message', (event) => {
            let message;
            try {
                message = JSON.parse(event.data);
            } catch {
                return;
            }

            if (message.type === 'pong') {
                clearTimeout(pongTimer);
                return;
            }
            if (message.type === 'session.authenticated') {
                attempt = 0;
                onStateChange('online');
                startHeartbeat();
            }
            onMessage(message);
        });

        ws.addEventListener('close', (event) => {
            stopHeartbeat();
            if (stopped) return;
            if (event.code === 4001) {
                stopped = true;
                onStateChange('offline');
                onUnauthorized();
                return;
            }
            scheduleReconnect();
        });

        // Chyba vždy vede i na 'close', tam se řeší znovupřipojení
        ws.addEventListener('error', () => {});
    }

    function scheduleReconnect() {
        attempt += 1;
        onStateChange('offline');
        // 1 s, 2 s, 4 s, 8 s, 15 s … + trocha náhody, ať se tablety nepřipojují všechny naráz
        const delay = Math.min(RETRY_MIN_MS * 2 ** (attempt - 1), RETRY_MAX_MS) * (0.8 + Math.random() * 0.4);
        retryTimer = setTimeout(connect, delay);
    }

    function startHeartbeat() {
        stopHeartbeat();
        pingTimer = setInterval(() => {
            send('ping');
            clearTimeout(pongTimer);
            pongTimer = setTimeout(() => ws.close(), PONG_TIMEOUT_MS);
        }, PING_EVERY_MS);
    }

    function stopHeartbeat() {
        clearInterval(pingTimer);
        clearTimeout(pongTimer);
    }

    // Tablet se probudil / vrátila se síť – nečekat na další pokus
    function reconnectNow() {
        if (stopped || ws?.readyState === WebSocket.OPEN || ws?.readyState === WebSocket.CONNECTING) return;
        attempt = 0;
        connect();
    }
    window.addEventListener('online', reconnectNow);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reconnectNow();
    });

    connect();
    return { send };
}
