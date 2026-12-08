const test = require('node:test');
const assert = require('node:assert/strict');
const { readBeacon } = require('../src/discovery');
const { sign } = require('../src/signature');

test('přijme jen oznámení podepsané stejným heslem', () => {
    const message = JSON.stringify({ service: 'pubsys-webhook', port: 3000, signature: sign('pubsys-webhook:3000', 'heslo-nase') });
    assert.deepEqual(readBeacon(message, 'heslo-nase'), { port: 3000 });
    assert.equal(readBeacon(message, 'heslo-cizi'), null);
    assert.equal(readBeacon('nesmysl', 'heslo-nase'), null);
});
