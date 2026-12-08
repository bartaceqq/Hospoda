// Základní validace příchozích událostí podle docs/contract.md.
// Vrací pole chybových hlášek (prázdné = v pořádku).

const STATUSES = ['pending', 'accepted', 'preparing', 'ready', 'delivering', 'delivered', 'cancelled'];

function envelopeErrors(body, eventType) {
    const errors = [];
    if (typeof body?.eventId !== 'string' || body.eventId.length < 8) errors.push('eventId je povinné');
    if (body?.eventType !== eventType) errors.push(`eventType musí být ${eventType}`);
    if (body?.schemaVersion !== 1) errors.push('schemaVersion musí být 1');
    if (typeof body?.data !== 'object' || body.data === null) errors.push('data jsou povinná');
    return errors;
}

function validateOrderCreated(body, allowedCallbackUrls) {
    const errors = envelopeErrors(body, 'order.created');
    if (errors.length) return errors;

    const d = body.data;
    if (typeof d.id !== 'string' || d.id.length < 8) errors.push('data.id je povinné');
    if (!Number.isInteger(d.tableId) || d.tableId < 1) errors.push('data.tableId musí být kladné celé číslo');
    if (!allowedCallbackUrls.includes(d.callbackUrl)) errors.push('data.callbackUrl není mezi povolenými adresami');
    if (d.currency !== 'CZK') errors.push('data.currency musí být CZK');
    if (d.status !== 'pending') errors.push('data.status musí být pending');
    if (!Array.isArray(d.items) || d.items.length === 0) {
        errors.push('data.items musí být neprázdné pole');
        return errors;
    }

    let sum = 0;
    d.items.forEach((item, i) => {
        if (!Number.isInteger(item?.productId)) errors.push(`items[${i}].productId`);
        if (typeof item?.name !== 'string' || !item.name) errors.push(`items[${i}].name`);
        if (!Number.isInteger(item?.quantity) || item.quantity < 1) errors.push(`items[${i}].quantity`);
        if (!Number.isInteger(item?.unitPrice) || item.unitPrice < 0) errors.push(`items[${i}].unitPrice (haléře, celé číslo)`);
        if (item?.note !== undefined && typeof item.note !== 'string') errors.push(`items[${i}].note`);
        sum += (item?.quantity || 0) * (item?.unitPrice || 0);
    });
    if (!Number.isInteger(d.total) || d.total !== sum) errors.push('data.total neodpovídá součtu položek');
    return errors;
}

function validateWaiterCall(body) {
    const errors = envelopeErrors(body, 'waiter.called');
    if (errors.length) return errors;
    const d = body.data;
    if (typeof d.id !== 'string') errors.push('data.id je povinné');
    if (!Number.isInteger(d.tableId) || d.tableId < 1) errors.push('data.tableId');
    if (!['service', 'bill'].includes(d.reason)) errors.push('data.reason musí být service nebo bill');
    return errors;
}

module.exports = { STATUSES, validateOrderCreated, validateWaiterCall };
