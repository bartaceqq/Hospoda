const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const menu = require('./menu-data');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    icon TEXT NOT NULL,
    sort INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY,
    category_id INTEGER NOT NULL REFERENCES categories(id),
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    portion TEXT NOT NULL,
    price INTEGER NOT NULL CHECK (price >= 0),
    image TEXT NOT NULL,
    allergens TEXT NOT NULL DEFAULT '',
    available INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS tables (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    token_hash TEXT UNIQUE,
    current_visit_id TEXT
);

CREATE TABLE IF NOT EXISTS visits (
    id TEXT PRIMARY KEY,
    table_id INTEGER NOT NULL REFERENCES tables(id),
    started_at TEXT NOT NULL,
    closed_at TEXT
);

CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    table_id INTEGER NOT NULL REFERENCES tables(id),
    visit_id TEXT NOT NULL REFERENCES visits(id),
    client_request_id TEXT,
    status TEXT NOT NULL,
    version INTEGER NOT NULL,
    delivery_state TEXT NOT NULL,
    delivery_error TEXT,
    total INTEGER NOT NULL,
    currency TEXT NOT NULL DEFAULT 'CZK',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (table_id, client_request_id)
);

CREATE TABLE IF NOT EXISTS order_items (
    id INTEGER PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES orders(id),
    product_id INTEGER NOT NULL REFERENCES products(id),
    name TEXT NOT NULL,
    quantity INTEGER NOT NULL,
    unit_price INTEGER NOT NULL,
    note TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS order_status_history (
    id INTEGER PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES orders(id),
    status TEXT NOT NULL,
    version INTEGER NOT NULL,
    event_id TEXT,
    changed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS processed_events (
    event_id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    order_id TEXT,
    result TEXT NOT NULL,
    received_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS outbox (
    event_id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    path TEXT NOT NULL,
    payload TEXT NOT NULL,
    order_id TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL,
    last_error TEXT,
    created_at TEXT NOT NULL,
    sent_at TEXT
);

CREATE TABLE IF NOT EXISTS waiter_calls (
    id TEXT PRIMARY KEY,
    table_id INTEGER NOT NULL REFERENCES tables(id),
    visit_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orders_visit ON orders(visit_id);
CREATE INDEX IF NOT EXISTS idx_outbox_due ON outbox(status, next_attempt_at);
`;

function openDatabase(dbPath) {
    if (dbPath !== ':memory:') {
        fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }

    const db = new DatabaseSync(dbPath);
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    db.exec(SCHEMA);
    seed(db);
    return db;
}

// Spustí funkci v jedné SQL transakci (buď se uloží vše, nebo nic)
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

function seed(db) {
    const count = db.prepare('SELECT COUNT(*) AS n FROM categories').get().n;
    if (count === 0) {
        transaction(db, () => {
            const insertCategory = db.prepare(
                'INSERT INTO categories (slug, name, icon, sort) VALUES (?, ?, ?, ?)'
            );
            const ids = {};
            menu.categories.forEach((c, i) => {
                ids[c.slug] = insertCategory.run(c.slug, c.name, c.icon, i).lastInsertRowid;
            });

            const insertProduct = db.prepare(`
                INSERT INTO products (category_id, name, description, portion, price, image, allergens, available)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `);
            for (const [slug, name, description, portion, price, image, allergens] of menu.products) {
                insertProduct.run(
                    ids[slug], name, description, portion, price, image, allergens,
                    menu.unavailable.has(name) ? 0 : 1
                );
            }
        });
    }

    const tables = db.prepare('SELECT COUNT(*) AS n FROM tables').get().n;
    if (tables === 0) {
        const insertTable = db.prepare('INSERT INTO tables (id, name) VALUES (?, ?)');
        for (let i = 1; i <= 12; i++) insertTable.run(i, `Stůl ${i}`);
    }
}

module.exports = { openDatabase, transaction };
