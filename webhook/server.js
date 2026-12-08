const { readConfig } = require('./src/config');
const { createApp } = require('./src/app');
const { startAnnouncing } = require('./src/discovery');
const { lanAddress } = require('./src/network');

const config = readConfig();
if (!config.webhookSecret) console.warn('POZOR: není nastaven WEBHOOK_SECRET – viz .env.example');

const instance = createApp(config);
let stopDiscovery = null;

instance.listen().then((port) => {
    const ip = lanAddress();
    console.log(`PubSys Webhook (obsluha) běží na http://${config.host}:${port}`);
    console.log(`Rozhraní obsluhy v síti: http://${ip}:${port}/`);

    if (instance.pinGenerated) {
        console.log(`Vygenerovaný PIN obsluhy (vývoj): ${instance.staffPin}`);
    } else if (!instance.staffPin) {
        console.warn('POZOR: není nastaven STAFF_PIN – přihlášení do rozhraní obsluhy nebude fungovat.');
    }

    if (config.discovery && config.webhookSecret) {
        stopDiscovery = startAnnouncing({ config: { ...config, port }, log: console.log });
        console.log('Ohlašuji se v místní síti – WebSocket server nás najde sám.');
    }
});

async function shutdown() {
    if (stopDiscovery) stopDiscovery();
    await instance.stop();
    process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
