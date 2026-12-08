// Stavový automat objednávky podle zadání a docs/contract.md.
// Povolené přechody:
//   pending    -> accepted | cancelled
//   accepted   -> preparing | cancelled
//   preparing  -> ready | cancelled
//   ready      -> delivering
//   delivering -> delivered
//   delivered  -> (konečný stav)
//   cancelled  -> (konečný stav)

const STATUSES = ['pending', 'accepted', 'preparing', 'ready', 'delivering', 'delivered', 'cancelled'];

const STATUS_LABELS = {
    pending: 'Čeká na potvrzení',
    accepted: 'Přijato',
    preparing: 'Připravuje se',
    ready: 'Připraveno',
    delivering: 'Nese se ke stolu',
    delivered: 'Doručeno',
    cancelled: 'Zrušeno',
};

// Popisky tlačítek pro přechod do cílového stavu v rozhraní obsluhy
const ACTION_LABELS = {
    accepted: 'Přijmout',
    preparing: 'Začít připravovat',
    ready: 'Připraveno',
    delivering: 'Nese se ke stolu',
    delivered: 'Doručeno',
    cancelled: 'Zrušit',
};

const TRANSITIONS = {
    pending: ['accepted', 'cancelled'],
    accepted: ['preparing', 'cancelled'],
    preparing: ['ready', 'cancelled'],
    ready: ['delivering'],
    delivering: ['delivered'],
    delivered: [],
    cancelled: [],
};

const FINAL_STATUSES = new Set(['delivered', 'cancelled']);

function isValidStatus(status) {
    return typeof status === 'string' && Object.hasOwn(TRANSITIONS, status);
}

function allowedNextStatuses(fromStatus) {
    return TRANSITIONS[fromStatus] ? [...TRANSITIONS[fromStatus]] : [];
}

function canTransition(fromStatus, toStatus) {
    return Boolean(TRANSITIONS[fromStatus]?.includes(toStatus));
}

function isFinalStatus(status) {
    return FINAL_STATUSES.has(status);
}

function transitionError(fromStatus, toStatus) {
    const allowed = allowedNextStatuses(fromStatus);
    if (allowed.length === 0) {
        return `Objednávka je v konečném stavu „${STATUS_LABELS[fromStatus] || fromStatus}“ a nelze ji dál měnit.`;
    }
    const list = allowed.map((s) => `${STATUS_LABELS[s]} (${s})`).join(', ');
    return `Neplatný přechod ze stavu ${fromStatus} do ${toStatus}. Povolené další stavy: ${list}.`;
}

module.exports = {
    STATUSES,
    STATUS_LABELS,
    ACTION_LABELS,
    TRANSITIONS,
    FINAL_STATUSES,
    isValidStatus,
    allowedNextStatuses,
    canTransition,
    isFinalStatus,
    transitionError,
};
