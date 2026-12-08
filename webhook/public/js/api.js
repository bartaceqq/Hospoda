// Komunikace s backendem obsluhy (/api/staff/*) přes fetch() a Authorization: Bearer token.

export class ApiError extends Error {
    constructor(status, message, data = null) {
        super(message);
        this.status = status;
        this.data = data;
    }
}

export function createApi(getToken) {
    async function request(method, path, body) {
        const token = getToken();
        let res;
        try {
            res = await fetch(path, {
                method,
                headers: {
                    'Content-Type': 'application/json',
                    ...(token ? { Authorization: `Bearer ${token}` } : {}),
                },
                body: body !== undefined ? JSON.stringify(body) : undefined,
                signal: AbortSignal.timeout(10000),
            });
        } catch {
            throw new ApiError(0, 'Server je nedostupný. Zkontrolujte připojení k síti.');
        }

        const data = await res.json().catch(() => null);
        if (!res.ok) {
            throw new ApiError(res.status, data?.error || `Chyba požadavku (HTTP ${res.status})`, data);
        }
        return data;
    }

    return {
        login: (pin) => request('POST', '/api/staff/login', { pin }),
        logout: () => request('POST', '/api/staff/logout'),
        session: () => request('GET', '/api/staff/session'),
        orders: () => request('GET', '/api/staff/orders?includeFinished=1'),
        setOrderStatus: (id, status) => request('PATCH', `/api/staff/orders/${encodeURIComponent(id)}/status`, { status }),
        waiterCalls: () => request('GET', '/api/staff/waiter-calls'),
        handleWaiterCall: (id) => request('POST', `/api/staff/waiter-calls/${encodeURIComponent(id)}/handle`),
        webhooks: (status = 'all') => request('GET', `/api/staff/webhooks?status=${encodeURIComponent(status)}`),
        retryWebhook: (eventId) => request('POST', `/api/staff/webhooks/${encodeURIComponent(eventId)}/retry`),
        stats: () => request('GET', '/api/staff/stats'),
    };
}

// Živý proud událostí (SSE) přes fetch() – umožňuje poslat hlavičku Authorization: Bearer bez tokenu v URL.
export function connectEvents({ getToken, onEvent, onState, onUnauthorized }) {
    let closed = false;
    let controller = null;
    let retryTimer = null;
    let attempt = 0;

    async function connect() {
        if (closed) return;
        const token = getToken();
        if (!token) return;

        onState('connecting');
        controller = new AbortController();

        try {
            const res = await fetch('/api/staff/events', {
                headers: { Authorization: `Bearer ${token}` },
                signal: controller.signal,
            });

            if (res.status === 401) {
                onState('offline');
                onUnauthorized();
                return;
            }
            if (!res.ok || !res.body) {
                throw new Error(`HTTP ${res.status}`);
            }

            attempt = 0;
            onState('online');

            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';

            while (!closed) {
                const { value, done } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });

                const frames = buffer.split('\n\n');
                buffer = frames.pop();

                for (const frame of frames) {
                    if (!frame.trim() || frame.startsWith(':')) continue;
                    let eventName = 'message';
                    let dataText = '';
                    for (const line of frame.split('\n')) {
                        if (line.startsWith('event:')) eventName = line.slice(6).trim();
                        else if (line.startsWith('data:')) dataText += line.slice(5).trim();
                    }
                    if (eventName !== 'connected') {
                        let parsed = null;
                        try { parsed = dataText ? JSON.parse(dataText) : null; } catch { parsed = null; }
                        onEvent(eventName, parsed);
                    }
                }
            }
        } catch (err) {
            if (closed || err.name === 'AbortError') return;
        }

        if (closed) return;
        onState('offline');
        attempt += 1;
        const waitMs = Math.min(1000 * 2 ** (attempt - 1), 15000);
        retryTimer = setTimeout(connect, waitMs);
    }

    connect();

    return {
        close() {
            closed = true;
            if (retryTimer) clearTimeout(retryTimer);
            if (controller) controller.abort();
        },
    };
}
