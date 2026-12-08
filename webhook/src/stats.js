const { STATUSES } = require('./status-machine');
const { getItemStation } = require('./kitchen');

// Spočítá provozní statistiky pro rozhraní obsluhy
function getStats(db, now = new Date()) {
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();

    // Tržba dnes – výhradně doručené (delivered) objednávky
    const todayRow = db.prepare(`
        SELECT COALESCE(SUM(total), 0) AS revenue, COUNT(*) AS count
        FROM orders
        WHERE status = 'delivered'
          AND COALESCE(delivered_at, updated_at) >= ?
    `).get(todayStart);

    const totalDeliveredRow = db.prepare(`
        SELECT COALESCE(SUM(total), 0) AS revenue, COUNT(*) AS count
        FROM orders
        WHERE status = 'delivered'
    `).get();

    // Počty objednávek podle stavu
    const countsByStatus = {};
    for (const status of STATUSES) countsByStatus[status] = 0;
    for (const row of db.prepare('SELECT status, COUNT(*) AS count FROM orders GROUP BY status').all()) {
        countsByStatus[row.status] = row.count;
    }

    // Nejprodávanější položky (ze všech nezrušených objednávek)
    const topItems = db.prepare(`
        SELECT
            oi.product_id AS productId,
            oi.name AS name,
            SUM(oi.quantity) AS quantity,
            SUM(oi.quantity * oi.unit_price) AS revenue
        FROM order_items oi
        JOIN orders o ON o.id = oi.order_id
        WHERE o.status != 'cancelled'
        GROUP BY oi.product_id, oi.name
        ORDER BY quantity DESC, revenue DESC
        LIMIT 10
    `).all().map((item) => ({
        productId: item.productId,
        name: item.name,
        station: getItemStation(item.productId),
        quantity: item.quantity,
        revenue: item.revenue,
    }));

    // Průměrná doba vyřízení od přijetí (pending) do doručení (delivered)
    const deliveredRows = db.prepare(`
        SELECT received_at, COALESCE(delivered_at, updated_at) AS finished_at
        FROM orders
        WHERE status = 'delivered'
    `).all();

    let avgDeliverySeconds = null;
    if (deliveredRows.length > 0) {
        let totalSec = 0;
        let valid = 0;
        for (const r of deliveredRows) {
            const start = Date.parse(r.received_at);
            const end = Date.parse(r.finished_at);
            if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
                totalSec += (end - start) / 1000;
                valid += 1;
            }
        }
        if (valid > 0) avgDeliverySeconds = Math.round(totalSec / valid);
    }

    // Souhrn stavu doručování webhooků
    const webhookCounts = { pending: 0, failed: 0, delivered: 0, totalAttempts: 0 };
    for (const row of db.prepare('SELECT status, COUNT(*) AS count FROM webhook_outbox GROUP BY status').all()) {
        if (Object.hasOwn(webhookCounts, row.status)) webhookCounts[row.status] = row.count;
    }
    webhookCounts.totalAttempts = db.prepare('SELECT COUNT(*) AS count FROM webhook_attempts').get().count;

    const openWaiterCalls = db.prepare('SELECT COUNT(*) AS count FROM waiter_calls WHERE handled_at IS NULL').get().count;

    return {
        revenueToday: todayRow.revenue,
        deliveredTodayCount: todayRow.count,
        revenueTotal: totalDeliveredRow.revenue,
        deliveredTotalCount: totalDeliveredRow.count,
        countsByStatus,
        topItems,
        avgDeliverySeconds,
        avgDeliveryMinutes: avgDeliverySeconds === null ? null : Math.round((avgDeliverySeconds / 60) * 10) / 10,
        webhooks: webhookCounts,
        openWaiterCalls,
    };
}

module.exports = { getStats };
