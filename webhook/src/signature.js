const crypto = require('node:crypto');

// Podpis = HMAC-SHA256 nad PŮVODNÍM tělem požadavku, hlavička:
//   X-Webhook-Signature: sha256=<hex>
function sign(rawBody, secret) {
    const hex = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    return `sha256=${hex}`;
}

function verify(rawBody, header, secret) {
    if (!secret || typeof header !== 'string' || !rawBody) return false;

    const expected = Buffer.from(sign(rawBody, secret));
    const received = Buffer.from(header.trim());

    // timingSafeEqual vyžaduje stejnou délku
    if (expected.length !== received.length) return false;
    return crypto.timingSafeEqual(expected, received);
}

module.exports = { sign, verify };
