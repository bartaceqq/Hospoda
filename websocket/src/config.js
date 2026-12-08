const path = require('node:path');
const { addressFor } = require('./network');

// Načte .env, pokud existuje (Node.js >= 20.12 umí .env bez knihovny dotenv)
try {
    process.loadEnvFile(path.join(__dirname, '..', '.env'));
} catch {
    // .env není povinný – stačí proměnné prostředí
}

function readConfig(overrides = {}) {
    const env = { ...process.env, ...overrides };
    const port = Number(env.PORT ?? 3001);

    // Bez PARTNER_URL se partner hledá sám v síti; bez PUBLIC_URL si svou adresu odvodíme
    const partnerUrl = (env.PARTNER_URL || 'http://localhost:3000').replace(/\/$/, '');
    const publicUrl = env.PUBLIC_URL || `http://${addressFor(new URL(partnerUrl).hostname)}:${port}`;

    return {
        env: env.NODE_ENV || 'development',
        host: env.HOST || '0.0.0.0',
        port,
        // Naše adresa z pohledu partnera – z ní se skládá callbackUrl
        publicUrl: publicUrl.replace(/\/$/, ''),
        publicAuto: !env.PUBLIC_URL,
        // Adresa partnerského (Webhook) serveru
        partnerUrl,
        discovery: !env.PARTNER_URL && env.DISCOVERY !== '0',
        discoveryPort: Number(env.DISCOVERY_PORT || 41234),
        webhookSecret: env.WEBHOOK_SECRET || '',
        adminToken: env.ADMIN_TOKEN || '',
        dbPath: env.DB_PATH === ':memory:'
            ? ':memory:'
            : path.resolve(__dirname, '..', env.DB_PATH || 'data/pubsys.db'),
        partnerTimeoutMs: Number(env.PARTNER_TIMEOUT_MS ?? 5000),
        retryBaseMs: Number(env.RETRY_BASE_MS ?? 2000),
        retryMaxMs: Number(env.RETRY_MAX_MS ?? 5 * 60 * 1000),
        retryMaxAttempts: Number(env.RETRY_MAX_ATTEMPTS ?? 200),
        heartbeatMs: Number(env.HEARTBEAT_MS ?? 30000),
        waiterCallCooldownMs: Number(env.WAITER_CALL_COOLDOWN_MS ?? 60000),
        quiet: env.QUIET === '1',
    };
}

module.exports = { readConfig };
