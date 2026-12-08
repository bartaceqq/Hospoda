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
    updated_at TEXT NOT NULL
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
    received_at TEXT NOT NULL
);

-- Jednoduchý log odeslaných webhooků. TODO (partnerská skupina): opakované doručování a historie.
CREATE TABLE IF NOT EXISTS webhook_log (
    event_id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    response_status INTEGER,
    error TEXT,
    sent_at TEXT NOT NULL
);
`;

function openDatabase(dbPath) {
    if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const db = new DatabaseSync(dbPath);
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    db.exec(SCHEMA);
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
