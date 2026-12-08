const { STATUS_LABELS, ACTION_LABELS, allowedNextStatuses, isFinalStatus } = require('./status-machine');

// Rozdělení položek na bar (nápoje) a kuchyni podle productId z jídelního lístku.
// V websocket/src/menu-data.js začínají ID od 1 v pořadí pole:
//   1–6   pivo       -> bar
//   7–11  nealko     -> bar
//   12–14 káva a čaj -> bar
//   15–18 k pivu     -> kuchyně
//   19–21 polévky    -> kuchyně
//   22–27 hlavní     -> kuchyně
//   28–30 burgery    -> kuchyně
//   31–32 saláty     -> kuchyně
//   33–35 dezerty    -> kuchyně
// (Sdílený kontrakt zakazuje importovat kód z druhé aplikace, mapování držíme zde.)

const BAR_PRODUCT_IDS = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);

// Výchozí prahy (v minutách) pro zvýraznění dlouho čekajících objednávek
const DEFAULT_WAIT_THRESHOLDS_MIN = {
    accepted: 5,
    preparing: 15,
    ready: 5,
};

function getItemStation(productId) {
    return BAR_PRODUCT_IDS.has(Number(productId)) ? 'bar' : 'kitchen';
}

// Odhad doby přípravy jedné položky v minutách podle produktového ID
function basePrepMinutes(productId) {
    const id = Number(productId);
    if (id >= 1 && id <= 11) return 2;   // pivo, nealko
    if (id >= 12 && id <= 14) return 3;  // káva a čaj
    if (id >= 15 && id <= 16) return 4;  // studené k pivu (hermelín, utopenci)
    if (id >= 17 && id <= 18) return 8;  // teplé k pivu (kroužky, topinky)
    if (id >= 19 && id <= 21) return 6;  // polévky
    if (id >= 22 && id <= 30) return 15; // hlavní jídla a burgery
    if (id >= 31 && id <= 35) return 9;  // saláty a dezerty
    return 12;                           // neznámý produkt v kuchyni
}

// Odhad celkové doby přípravy objednávky (bar a kuchyně pracují souběžně)
function estimatePreparationMinutes(items) {
    let barBase = 0;
    let barQty = 0;
    let kitchenBase = 0;
    let kitchenQty = 0;

    for (const item of items) {
        const station = getItemStation(item.product_id ?? item.productId);
        const prep = basePrepMinutes(item.product_id ?? item.productId);
        const qty = Number(item.quantity) || 1;
        if (station === 'bar') {
            barBase = Math.max(barBase, prep);
            barQty += qty;
        } else {
            kitchenBase = Math.max(kitchenBase, prep);
            kitchenQty += qty;
        }
    }

    const barTime = barQty > 0 ? barBase + Math.min(Math.floor((barQty - 1) / 3), 6) : 0;
    const kitchenTime = kitchenQty > 0 ? kitchenBase + Math.min((kitchenQty - 1) * 2, 15) : 0;
    return Math.max(2, barTime, kitchenTime);
}

// Vrací práh v minutách pro zvýraznění dlouho čekající objednávky (jen accepted/preparing/ready)
function overdueThresholdMinutes(status, estimatedPrepMin, customThresholdMin = null) {
    if (!['accepted', 'preparing', 'ready'].includes(status)) return null;
    if (Number.isFinite(customThresholdMin) && customThresholdMin > 0) return customThresholdMin;
    if (status === 'preparing') return Math.max(DEFAULT_WAIT_THRESHOLDS_MIN.preparing, estimatedPrepMin);
    return DEFAULT_WAIT_THRESHOLDS_MIN[status];
}

// Obohatí objednávku z DB o stanice, odhad přípravy, čekání, prioritu a povolené akce
function enrichOrder(order, { activeCallsByTable = new Map(), deliveryByOrder = new Map(), nowMs = Date.now(), waitThresholdMin = null } = {}) {
    const items = (order.items || []).map((item) => {
        const productId = item.product_id ?? item.productId;
        const station = getItemStation(productId);
        return {
            productId,
            name: item.name,
            quantity: item.quantity,
            unitPrice: item.unit_price ?? item.unitPrice,
            note: item.note || '',
            station,
        };
    });

    const stations = [];
    if (items.some((i) => i.station === 'bar')) stations.push('bar');
    if (items.some((i) => i.station === 'kitchen')) stations.push('kitchen');

    const estimatedPrepMin = estimatePreparationMinutes(items);
    const receivedMs = Date.parse(order.received_at) || nowMs;
    const statusChangedMs = Date.parse(order.status_changed_at || order.updated_at || order.received_at) || receivedMs;
    const waitingSeconds = Math.max(0, Math.floor((nowMs - receivedMs) / 1000));
    const statusWaitingSeconds = Math.max(0, Math.floor((nowMs - statusChangedMs) / 1000));
    const waitingMinutes = Math.floor(waitingSeconds / 60);
    const statusWaitingMinutes = Math.floor(statusWaitingSeconds / 60);

    const thresholdMin = overdueThresholdMinutes(order.status, estimatedPrepMin, waitThresholdMin);
    const isOverdue = thresholdMin !== null && statusWaitingSeconds >= thresholdMin * 60;

    const activeCall = activeCallsByTable.get(order.table_id) || null;
    let priority = 'normal';
    if (!isFinalStatus(order.status)) {
        if (isOverdue || activeCall === 'bill') priority = 'urgent';
        else if (activeCall === 'service') priority = 'high';
    }

    const allowedTransitions = allowedNextStatuses(order.status).map((status) => ({
        status,
        label: ACTION_LABELS[status] || STATUS_LABELS[status] || status,
    }));

    return {
        id: order.id,
        tableId: order.table_id,
        status: order.status,
        statusLabel: STATUS_LABELS[order.status] || order.status,
        allowedTransitions,
        version: order.version,
        total: order.total,
        currency: order.currency,
        receivedAt: order.received_at,
        updatedAt: order.updated_at,
        statusChangedAt: order.status_changed_at || order.updated_at,
        deliveredAt: order.delivered_at || null,
        items,
        stations,
        estimatedPrepMin,
        waitingSeconds,
        waitingMinutes,
        statusWaitingMinutes,
        overdueThresholdMin: thresholdMin,
        isOverdue,
        activeCall,
        priority,
        deliveryStatus: deliveryByOrder.get(order.id) || 'none',
    };
}

// Priorita aktivních přivolání u stolu: účet (bill) má vyšší prioritu než běžné přivolání (service)
function callUrgency(reason) {
    if (reason === 'bill') return 2;
    if (reason === 'service') return 1;
    return 0;
}

// Seřadí objednávky podle priority:
// - aktivní: nejdříve dlouho čekající (overdue), pak stoly s přivoláním (účet > obsluha), pak nejstarší nejdříve
// - dokončené (delivered/cancelled): nejnovější nejdříve
function sortOrdersByPriority(orders) {
    return [...orders].sort((a, b) => {
        const aFinal = isFinalStatus(a.status);
        const bFinal = isFinalStatus(b.status);
        if (aFinal !== bFinal) return aFinal ? 1 : -1;

        if (aFinal && bFinal) {
            return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
        }

        if (a.isOverdue !== b.isOverdue) return a.isOverdue ? -1 : 1;

        const callDiff = callUrgency(b.activeCall) - callUrgency(a.activeCall);
        if (callDiff !== 0) return callDiff;

        return Date.parse(a.receivedAt) - Date.parse(b.receivedAt);
    });
}

// Seřadí přivolání obsluhy: nevyřízená nejdříve, účet (bill) před obsluhou (service), nejstarší nejdříve
function sortWaiterCalls(calls) {
    return [...calls].sort((a, b) => {
        const aHandled = Boolean(a.handledAt);
        const bHandled = Boolean(b.handledAt);
        if (aHandled !== bHandled) return aHandled ? 1 : -1;

        if (!aHandled) {
            const diff = callUrgency(b.reason) - callUrgency(a.reason);
            if (diff !== 0) return diff;
            return Date.parse(a.createdAt) - Date.parse(b.createdAt);
        }
        return Date.parse(b.handledAt) - Date.parse(a.handledAt);
    });
}

module.exports = {
    BAR_PRODUCT_IDS,
    DEFAULT_WAIT_THRESHOLDS_MIN,
    getItemStation,
    estimatePreparationMinutes,
    overdueThresholdMinutes,
    enrichOrder,
    sortOrdersByPriority,
    sortWaiterCalls,
};
