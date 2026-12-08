const crypto = require('node:crypto');
const { transaction } = require('./db');
const { AppError } = require('./errors');
const { ORDER_STATUSES, isOrderStatus } = require('./statuses');

const LIMITS = { lines: 30, quantity: 20, totalQuantity: 60, note: 140 };

// ---------- Jídelní lístek ----------

function getMenu(db) {
    const categories = db.prepare('SELECT id, slug, name, icon FROM categories ORDER BY sort').all();
    const products = db.prepare(`
        SELECT id, category_id AS categoryId, name, description, portion, price, image, allergens, available
        FROM products ORDER BY category_id, id
    `).all().map((p) => ({ ...p, available: p.available === 1 }));
    return { currency: 'CZK', categories, products };
}

// ---------- Vytvoření objednávky ----------

function validateItems(items) {
    if (!Array.isArray(items) || items.length === 0) {
        throw new AppError(400, 'empty_order', 'Košík je prázdný.');
    }
    if (items.length > LIMITS.lines) {
        throw new AppError(400, 'too_many_items', `Objednávka může mít nejvýše ${LIMITS.lines} řádků.`);
    }

    let totalQuantity = 0;
    const clean = items.map((item) => {
        const productId = Number(item?.productId);
        const quantity = Number(item?.quantity);
        const note = typeof item?.note === 'string' ? item.note.trim() : '';

        if (!Number.isInteger(productId) || productId <= 0) {
            throw new AppError(400, 'invalid_product', 'Neplatný produkt v košíku.');
        }
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > LIMITS.quantity) {
            throw new AppError(400, 'invalid_quantity', `Množství musí být 1 až ${LIMITS.quantity} ks.`);
        }
        if (note.length > LIMITS.note) {
            throw new AppError(400, 'note_too_long', `Poznámka může mít nejvýše ${LIMITS.note} znaků.`);
        }
        totalQuantity += quantity;
        return { productId, quantity, note };
    });

    if (totalQuantity > LIMITS.totalQuantity) {
        throw new AppError(400, 'too_many_items', `Najednou lze objednat nejvýše ${LIMITS.totalQuantity} kusů.`);
    }
    return clean;
}

function createOrder(db, config, { tableId, visitId, items, clientRequestId }) {
    const lines = validateItems(items);
    const requestId = typeof clientRequestId === 'string' && clientRequestId.length <= 64
        ? clientRequestId
        : null;

    return transaction(db, () => {
        // Dvojité ťuknutí / opakované odeslání stejného košíku nevytvoří druhou objednávku
        if (requestId) {
            const existing = db.prepare('SELECT id FROM orders WHERE table_id = ? AND client_request_id = ?')
                .get(tableId, requestId);
            if (existing) return { order: getOrder(db, existing.id), created: false };
        }

        // Ceny bereme VŽDY z databáze, nikdy od klienta
        const getProduct = db.prepare('SELECT id, name, price, available FROM products WHERE id = ?');
        let total = 0;
        const priced = lines.map((line) => {
            const product = getProduct.get(line.productId);
            if (!product) {
                throw new AppError(400, 'invalid_product', 'Produkt v košíku už v nabídce není.');
            }
            if (product.available !== 1) {
                throw new AppError(409, 'product_unavailable', `${product.name} je bohužel vyprodaný.`, { productId: product.id });
            }
            total += product.price * line.quantity;
            return { ...line, name: product.name, unitPrice: product.price };
        });

        const id = crypto.randomUUID();
        const now = new Date().toISOString();

        db.prepare(`
            INSERT INTO orders (id, table_id, visit_id, client_request_id, status, version,
                                delivery_state, total, currency, created_at, updated_at)
            VALUES (?, ?, ?, ?, 'pending', 1, 'queued', ?, 'CZK', ?, ?)
        `).run(id, tableId, visitId, requestId, total, now, now);

        const insertItem = db.prepare(`
            INSERT INTO order_items (order_id, product_id, name, quantity, unit_price, note)
            VALUES (?, ?, ?, ?, ?, ?)
        `);
        for (const p of priced) insertItem.run(id, p.productId, p.name, p.quantity, p.unitPrice, p.note);

        db.prepare('INSERT INTO order_status_history (order_id, status, version, changed_at) VALUES (?, ?, 1, ?)')
            .run(id, 'pending', now);

        // Událost pro partnera uložíme do persistentní fronty (outbox) ve STEJNÉ transakci.
        // Objednávka tak nikdy nezůstane uložená bez události (a naopak).
        const event = {
            eventId: crypto.randomUUID(),
            eventType: 'order.created',
            schemaVersion: 1,
            timestamp: now,
            data: {
                id,
                tableId,
                callbackUrl: `${config.publicUrl}/update`,
                items: priced.map((p) => ({
                    productId: p.productId,
                    name: p.name,
                    quantity: p.quantity,
                    unitPrice: p.unitPrice,
                    note: p.note,
                })),
                currency: 'CZK',
                total,
                status: 'pending',
            },
        };
        db.prepare(`
            INSERT INTO outbox (event_id, event_type, path, payload, order_id, next_attempt_at, created_at)
            VALUES (?, ?, '/order', ?, ?, ?, ?)
        `).run(event.eventId, event.eventType, JSON.stringify(event), id, Date.now(), now);

        return { order: getOrder(db, id), created: true };
    });
}

// ---------- Čtení objednávek ----------

function getOrder(db, id) {
    const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!row) return null;
    const items = db.prepare(`
        SELECT product_id AS productId, name, quantity, unit_price AS unitPrice, note
        FROM order_items WHERE order_id = ? ORDER BY id
    `).all(id);
    return toJson(row, items);
}

function toJson(row, items) {
    return {
        id: row.id,
        shortId: row.id.slice(0, 6).toUpperCase(),
        tableId: row.table_id,
        status: row.status,
        statusLabel: ORDER_STATUSES[row.status],
        version: row.version,
        deliveryState: row.delivery_state,
        total: row.total,
        currency: row.currency,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        items,
    };
}

function listVisitOrders(db, visitId) {
    const rows = db.prepare('SELECT id FROM orders WHERE visit_id = ? ORDER BY created_at').all(visitId);
    const orders = rows.map((r) => getOrder(db, r.id));
    const totalSpent = orders
        .filter((o) => o.status !== 'cancelled')
        .reduce((sum, o) => sum + o.total, 0);
    return { orders, totalSpent };
}

// ---------- Webhook: změna stavu od partnera ----------

function validateStatusEvent(body) {
    const data = body?.data;
    if (typeof body?.eventId !== 'string' || body.eventId.length < 8 || body.eventId.length > 100) {
        throw new AppError(400, 'invalid_event', 'Chybí platné eventId.');
    }
    if (body.eventType !== 'order.status_changed') {
        throw new AppError(400, 'unsupported_event', `Nepodporovaný eventType: ${body.eventType}`);
    }
    if (body.schemaVersion !== 1) {
        throw new AppError(400, 'unsupported_schema', 'Podporujeme pouze schemaVersion 1.');
    }
    if (typeof data?.orderId !== 'string' || !isOrderStatus(data.status)) {
        throw new AppError(400, 'invalid_event', 'Chybí orderId nebo platný status.');
    }
    if (!Number.isInteger(data.version) || data.version < 1) {
        throw new AppError(400, 'invalid_event', 'version musí být kladné celé číslo.');
    }
    return { eventId: body.eventId, orderId: data.orderId, status: data.status, version: data.version };
}

// Výsledek: applied | duplicate | stale. Neznámá objednávka = AppError 404.
function applyStatusEvent(db, body) {
    const event = validateStatusEvent(body);

    return transaction(db, () => {
        const now = new Date().toISOString();

        // 1) Deduplikace – stejné eventId zpracujeme jen jednou
        const seen = db.prepare('SELECT result FROM processed_events WHERE event_id = ?').get(event.eventId);
        if (seen) return { result: 'duplicate', order: getOrder(db, event.orderId) };

        const order = db.prepare('SELECT id, version FROM orders WHERE id = ?').get(event.orderId);
        if (!order) {
            // Událost NEukládáme – partner ji může zkusit poslat znovu
            throw new AppError(404, 'order_not_found', 'Objednávka neexistuje.');
        }

        const remember = db.prepare(`
            INSERT INTO processed_events (event_id, event_type, order_id, result, received_at)
            VALUES (?, 'order.status_changed', ?, ?, ?)
        `);

        // 2) Verzování – starší nebo stejná verze nesmí přepsat novější stav
        if (event.version <= order.version) {
            remember.run(event.eventId, order.id, 'stale', now);
            return { result: 'stale', order: getOrder(db, order.id) };
        }

        db.prepare(`
            UPDATE orders
            SET status = ?, version = ?, updated_at = ?, delivery_state = 'delivered', delivery_error = NULL
            WHERE id = ?
        `).run(event.status, event.version, now, order.id);

        // Partner zjevně objednávku má – případné čekající opakování už není potřeba
        db.prepare(`
            UPDATE outbox SET status = 'sent', sent_at = ?
            WHERE order_id = ? AND event_type = 'order.created' AND status = 'pending'
        `).run(now, order.id);

        db.prepare(`
            INSERT INTO order_status_history (order_id, status, version, event_id, changed_at)
            VALUES (?, ?, ?, ?, ?)
        `).run(order.id, event.status, event.version, event.eventId, now);

        remember.run(event.eventId, order.id, 'applied', now);
        return { result: 'applied', order: getOrder(db, order.id) };
    });
}

module.exports = { getMenu, createOrder, getOrder, listVisitOrders, applyStatusEvent, LIMITS };
