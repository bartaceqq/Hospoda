const test = require('node:test');
const assert = require('node:assert/strict');
const { sign, verify } = require('../src/signature');

test('podpis má formát sha256=<64 hex znaků>', () => {
    assert.match(sign('{"a":1}', 'klic'), /^sha256=[0-9a-f]{64}$/);
});

test('ověření projde jen se stejným tělem a klíčem', () => {
    const body = '{"eventId":"x"}';
    const signature = sign(body, 'klic');
    assert.equal(verify(Buffer.from(body), signature, 'klic'), true);
    assert.equal(verify(Buffer.from(body + ' '), signature, 'klic'), false);
    assert.equal(verify(Buffer.from(body), signature, 'jiny'), false);
    assert.equal(verify(Buffer.from(body), 'sha256=abc', 'klic'), false);
    assert.equal(verify(Buffer.from(body), undefined, 'klic'), false);
    assert.equal(verify(Buffer.from(body), signature, ''), false);
});
