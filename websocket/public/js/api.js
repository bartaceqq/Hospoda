// Tenká vrstva nad fetch(). Token tabletu posíláme v hlavičce Authorization.
export class ApiError extends Error {
    constructor(status, code, message, details) {
        super(message);
        this.status = status;
        this.code = code;
        this.details = details;
    }
}

export function createApi(token) {
    async function request(method, path, body) {
        let res;
        try {
            res = await fetch(path, {
                method,
                headers: {
                    'Content-Type': 'application/json',
                    ...(token ? { Authorization: `Bearer ${token}` } : {}),
                },
                body: body ? JSON.stringify(body) : undefined,
                signal: AbortSignal.timeout(10000),
            });
        } catch {
            throw new ApiError(0, 'network', 'Server je nedostupný. Zkontrolujte připojení tabletu k síti.');
        }

        const data = await res.json().catch(() => null);
        if (!res.ok) {
            const err = data?.error || {};
            throw new ApiError(res.status, err.code || 'error', err.message || 'Něco se pokazilo. Zkuste to prosím znovu.', err.details);
        }
        return data;
    }

    return {
        menu: () => request('GET', '/api/menu'),
        session: () => request('GET', '/api/session'),
        createOrder: (items, clientRequestId) => request('POST', '/api/orders', { items, clientRequestId }),
        callWaiter: (reason) => request('POST', '/api/waiter-calls', { reason }),
    };
}
