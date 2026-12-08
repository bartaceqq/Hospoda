// Pomocník pro integrační testování:
//   npm run status                      – vypíše objednávky
//   npm run status -- <orderId> preparing
//   npm run status -- last delivering   – změní poslední objednávku
const { readConfig } = require('../src/config');

const config = readConfig();
const base = process.env.SELF_URL || `http://localhost:${config.port}`;
const headers = { 'Content-Type': 'application/json' };
if (config.devApiToken) headers['X-Dev-Token'] = config.devApiToken;

async function main() {
    const [id, status] = process.argv.slice(2);
    const orders = await (await fetch(`${base}/orders`, { headers })).json();

    if (!id) {
        for (const o of orders) {
            console.log(`${o.id}  stůl ${String(o.table_id).padStart(2)}  ${o.status.padEnd(10)} v${o.version}  ${(o.total / 100).toFixed(2)} Kč`);
        }
        if (orders.length === 0) console.log('Zatím žádné objednávky.');
        return;
    }

    const orderId = id === 'last' ? orders[0]?.id : id;
    if (!orderId) throw new Error('Žádná objednávka');
    const res = await fetch(`${base}/orders/${orderId}/status`, { method: 'PATCH', headers, body: JSON.stringify({ status }) });
    console.log(res.status, JSON.stringify(await res.json(), null, 2));
}

main().catch((err) => {
    console.error(err.message);
    process.exit(1);
});
