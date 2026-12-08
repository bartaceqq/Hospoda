const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    table_id INTEGER NOT NULL,
    callback_url TEXT NOT NULL,
    status TEXT NOT NULL,
    version INTEGER NOT NULL,
    total INTEGER NOT NULL,
    currency TEXT NOT NULL,
    created_event_id TEXT NOT NULL UNIQUE,
    received_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    status_changed_at TEXT,
    delivered_at TEXT
);

CREATE TABLE IF NOT EXISTS order_items (
    id INTEGER PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES orders(id),
    product_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    quantity INTEGER NOT NULL,
    unit_price INTEGER NOT NULL,
    note TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS waiter_calls (
    id TEXT PRIMARY KEY,
    table_id INTEGER NOT NULL,
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL,
    received_at TEXT NOT NULL,
    handled_at TEXT
);

-- Persistentní fronta odchozích webhooků (outbox)
CREATE TABLE IF NOT EXISTS webhook_outbox (
    event_id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES orders(id),
    version INTEGER NOT NULL,
    callback_url TEXT NOT NULL,
    payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL,
    last_status INTEGER,
    last_error TEXT,
    created_at TEXT NOT NULL,
    delivered_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_outbox_order_version ON webhook_outbox(order_id, version);
CREATE INDEX IF NOT EXISTS idx_outbox_status_next ON webhook_outbox(status, next_attempt_at);

-- Historie každého jednotlivého pokusu o doručení webhooku
CREATE TABLE IF NOT EXISTS webhook_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id TEXT NOT NULL REFERENCES webhook_outbox(event_id),
    order_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    response_status INTEGER,
    response_body TEXT,
    error TEXT,
    duration_ms INTEGER NOT NULL,
    attempted_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_attempts_event ON webhook_attempts(event_id, attempt);
CREATE INDEX IF NOT EXISTS idx_attempts_time ON webhook_attempts(attempted_at DESC);

-- Relace přihlášené obsluhy (ukládáme jen SHA-256 otisk tokenu)
CREATE TABLE IF NOT EXISTS staff_sessions (
    token_hash TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    expires_at INTEGER NOT NULL
);

-- Ponecháno kvůli zpětné kompatibilitě se staršími databázemi
CREATE TABLE IF NOT EXISTS webhook_log (
    event_id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    response_status INTEGER,
    error TEXT,
    sent_at TEXT NOT NULL
);
`;

// Bezpečně přidá chybějící sloupec do existující tabulky (migrace starších DB souborů)
function addColumnIfMissing(db, table, column, definition) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!columns.some((c) => c.name === column)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
}

function migrate(db) {
    addColumnIfMissing(db, 'orders', 'status_changed_at', 'TEXT');
    addColumnIfMissing(db, 'orders', 'delivered_at', 'TEXT');
    addColumnIfMissing(db, 'waiter_calls', 'handled_at', 'TEXT');

    // Doplníme výchozí časy u starších záznamů, pokud chybí
    db.exec(`
        UPDATE orders SET status_changed_at = updated_at WHERE status_changed_at IS NULL;
        UPDATE orders SET delivered_at = updated_at WHERE status = 'delivered' AND delivered_at IS NULL;
    `);
}

function openDatabase(dbPath) {
    if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const db = new DatabaseSync(dbPath);
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    db.exec(SCHEMA);
    migrate(db);
    return db;
}

function transaction(db, fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
        const result = fn();
        db.exec('COMMIT');
        return result;
    } catch (err) {
        db.exec('ROLLBACK');
        throw err;
    }
}

module.exports = { openDatabase, transaction };
