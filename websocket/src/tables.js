const crypto = require('node:crypto');

// Tablet se prokazuje náhodným tokenem. V databázi držíme pouze jeho SHA-256 otisk,
// takže ani únik databáze neprozradí platné tokeny.
function hashToken(token) {
    return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function issueToken(db, tableId) {
    const token = crypto.randomBytes(24).toString('base64url');
    const result = db.prepare('UPDATE tables SET token_hash = ? WHERE id = ?').run(hashToken(token), tableId);
    if (result.changes === 0) throw new Error(`Stůl ${tableId} neexistuje`);
    return token;
}

function findTableByToken(db, token) {
    if (typeof token !== 'string' || token.length < 16 || token.length > 128) return null;
    return db.prepare('SELECT id, name, current_visit_id FROM tables WHERE token_hash = ?')
        .get(hashToken(token)) ?? null;
}

// Návštěva = jedna skupina hostů u stolu. Zákazník vidí jen objednávky aktuální návštěvy.
function currentVisitId(db, tableId) {
    const table = db.prepare('SELECT current_visit_id FROM tables WHERE id = ?').get(tableId);
    if (!table) return null;
    if (table.current_visit_id) return table.current_visit_id;
    return startVisit(db, tableId);
}

function startVisit(db, tableId) {
    const id = crypto.randomUUID();
    db.prepare('INSERT INTO visits (id, table_id, started_at) VALUES (?, ?, ?)')
        .run(id, tableId, new Date().toISOString());
    db.prepare('UPDATE tables SET current_visit_id = ? WHERE id = ?').run(id, tableId);
    return id;
}

// Obsluha uzavře návštěvu (např. po zaplacení) – tablet začne s čistou historií
function closeVisit(db, tableId) {
    const table = db.prepare('SELECT current_visit_id FROM tables WHERE id = ?').get(tableId);
    if (!table) return null;
    if (table.current_visit_id) {
        db.prepare('UPDATE visits SET closed_at = ? WHERE id = ?')
            .run(new Date().toISOString(), table.current_visit_id);
    }
    return startVisit(db, tableId);
}

module.exports = { hashToken, issueToken, findTableByToken, currentVisitId, closeVisit };
