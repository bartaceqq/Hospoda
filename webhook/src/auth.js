const crypto = require('node:crypto');

function hashValue(value) {
    return crypto.createHash('sha256').update(String(value)).digest();
}

function hashToken(token) {
    return crypto.createHash('sha256').update(String(token)).digest('hex');
}

// Porovnání PINu v konstantním čase (bez ohledu na rozdílnou délku vstupu)
function verifyPin(input, expected) {
    if (typeof input !== 'string' || !input || !expected) return false;
    return crypto.timingSafeEqual(hashValue(input), hashValue(expected));
}

// Přihlašování obsluhy PINem, relace přes náhodný Bearer token a omezení chybných pokusů
function createStaffAuth({ db, config, resolvedPin }) {
    const failedAttempts = new Map(); // ip -> pole časových razítek (ms)

    function clientKey(req) {
        return (req.socket?.remoteAddress || req.ip || 'unknown').replace(/^::ffff:/, '');
    }

    function recentFailures(key, now = Date.now()) {
        const cutoff = now - config.pinWindowMs;
        const list = (failedAttempts.get(key) || []).filter((ts) => ts > cutoff);
        if (list.length) failedAttempts.set(key, list);
        else failedAttempts.delete(key);
        return list;
    }

    function login(req, res) {
        if (!resolvedPin) {
            return res.status(503).json({ error: 'STAFF_PIN není na serveru nastaven.' });
        }

        const key = clientKey(req);
        const now = Date.now();
        const failures = recentFailures(key, now);

        if (failures.length >= config.pinMaxAttempts) {
            const oldest = failures[0];
            const retryAfterSec = Math.max(1, Math.ceil((oldest + config.pinWindowMs - now) / 1000));
            res.set('Retry-After', String(retryAfterSec));
            return res.status(429).json({
                error: `Příliš mnoho neúspěšných pokusů. Zkuste to znovu za ${retryAfterSec} s.`,
                retryAfterSec,
            });
        }

        const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
        if (!verifyPin(pin, resolvedPin)) {
            failures.push(now);
            failedAttempts.set(key, failures);
            const remaining = Math.max(0, config.pinMaxAttempts - failures.length);
            return res.status(401).json({
                error: remaining > 0
                    ? `Neplatný PIN. Zbývá pokusů: ${remaining}.`
                    : 'Neplatný PIN. Přihlášení bylo dočasně zablokováno.',
            });
        }

        failedAttempts.delete(key);

        // Úklid vypršelých relací + uložení nového náhodného tokenu (jen SHA-256 otisk)
        db.prepare('DELETE FROM staff_sessions WHERE expires_at <= ?').run(now);
        const token = crypto.randomBytes(32).toString('hex');
        const expiresAt = now + config.sessionTtlMs;
        db.prepare('INSERT INTO staff_sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)')
            .run(hashToken(token), new Date(now).toISOString(), expiresAt);

        return res.json({
            token,
            expiresAt: new Date(expiresAt).toISOString(),
        });
    }

    function requireStaff(req, res, next) {
        const header = req.get('authorization') || '';
        const match = header.match(/^Bearer\s+(\S+)$/i);
        if (!match) {
            return res.status(401).json({ error: 'Vyžadováno přihlášení obsluhy.' });
        }

        const tokenHash = hashToken(match[1]);
        const session = db.prepare('SELECT token_hash, expires_at FROM staff_sessions WHERE token_hash = ?').get(tokenHash);
        if (!session || session.expires_at <= Date.now()) {
            if (session) db.prepare('DELETE FROM staff_sessions WHERE token_hash = ?').run(tokenHash);
            return res.status(401).json({ error: 'Relace vypršela nebo je neplatná. Přihlaste se znovu.' });
        }

        req.staffSession = { tokenHash: session.token_hash, expiresAt: session.expires_at };
        return next();
    }

    function logout(req, res) {
        if (req.staffSession?.tokenHash) {
            db.prepare('DELETE FROM staff_sessions WHERE token_hash = ?').run(req.staffSession.tokenHash);
        }
        return res.json({ ok: true });
    }

    function sessionInfo(req, res) {
        return res.json({
            authenticated: true,
            expiresAt: new Date(req.staffSession.expiresAt).toISOString(),
        });
    }

    return { login, logout, sessionInfo, requireStaff };
}

module.exports = { createStaffAuth, verifyPin, hashToken };
