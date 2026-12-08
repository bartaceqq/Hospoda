const path = require('node:path');

try {
    process.loadEnvFile(path.join(__dirname, '..', '.env'));
} catch {
    // .env není povinný
}

function readConfig(overrides = {}) {
    const env = { ...process.env, ...overrides };
    return {
        env: env.NODE_ENV || 'development',
        host: env.HOST || '0.0.0.0',
        port: Number(env.PORT ?? 3000),
        webhookSecret: env.WEBHOOK_SECRET || '',
        staffPin: env.STAFF_PIN || '',
        discovery: env.DISCOVERY !== '0',
        discoveryPort: Number(env.DISCOVERY_PORT || 41234),
        // Bez ALLOWED_CALLBACK_URLS přijmeme i callback mířící zpět na odesílatele podepsané objednávky
        callbackAuto: !env.ALLOWED_CALLBACK_URLS,
        // Povolené callback adresy (oddělené čárkou). Objednávku s jinou callbackUrl odmítneme.
        allowedCallbackUrls: (env.ALLOWED_CALLBACK_URLS || 'http://localhost:3001/update')
            .split(',').map((u) => u.trim()).filter(Boolean),
        devApiToken: env.DEV_API_TOKEN || '',
        dbPath: env.DB_PATH === ':memory:'
            ? ':memory:'
            : path.resolve(__dirname, '..', env.DB_PATH || 'data/pubsys-webhook.db'),
        webhookTimeoutMs: Number(env.WEBHOOK_TIMEOUT_MS ?? 5000),
        retryBaseMs: Number(env.RETRY_BASE_MS ?? 2000),
        retryMaxMs: Number(env.RETRY_MAX_MS ?? 300000),
        retryMaxAttempts: Number(env.RETRY_MAX_ATTEMPTS ?? 200),
        deliveryPollMs: Number(env.DELIVERY_POLL_MS ?? 1000),
        waitThresholdMin: env.WAIT_THRESHOLD_MIN ? Number(env.WAIT_THRESHOLD_MIN) : null,
        sessionTtlMs: Number(env.SESSION_TTL_MS ?? 12 * 60 * 60 * 1000),
        pinMaxAttempts: Number(env.PIN_MAX_ATTEMPTS ?? 5),
        pinWindowMs: Number(env.PIN_WINDOW_MS ?? 5 * 60 * 1000),
        quiet: env.QUIET === '1',
    };
}

module.exports = { readConfig };
