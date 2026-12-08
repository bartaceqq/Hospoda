// Stav objednávky (autoritou je partnerský server)
const ORDER_STATUSES = {
    pending: 'Čeká na potvrzení',
    accepted: 'Objednávka přijata',
    preparing: 'Připravuje se',
    ready: 'Připraveno',
    delivering: 'Nese se ke stolu',
    delivered: 'Doručeno',
    cancelled: 'Zrušeno',
};

// Technický stav předání objednávky partnerskému serveru (řešíme my)
const DELIVERY_STATES = {
    queued: 'Ve frontě k odeslání',
    retrying: 'Obsluha je nedostupná, zkoušíme znovu',
    delivered: 'Předáno obsluze',
    failed: 'Nepodařilo se předat obsluze',
};

function isOrderStatus(value) {
    return Object.hasOwn(ORDER_STATUSES, value);
}

module.exports = { ORDER_STATUSES, DELIVERY_STATES, isOrderStatus };
