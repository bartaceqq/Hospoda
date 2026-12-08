const { readConfig } = require('./src/config');
const { createApp } = require('./src/app');
const { startDiscovery } = require('./src/discovery');
const { lanAddress } = require('./src/network');

const config = readConfig();

if (!config.webhookSecret) {
    console.warn('POZOR: není nastaven WEBHOOK_SECRET – webhooky od partnera budou odmítnuty. Viz .env.example');
}

const pubsys = createApp(config);

pubsys.listen().then((port) => {
    console.log(`PubSys WebSocket běží na http://${config.host}:${port}`);
    console.log(`Tablety: http://${lanAddress()}:${port}`);
    if (config.discovery && config.webhookSecret) {
        console.log('Hledám Webhook server v místní síti…');
        startDiscovery({ config, partner: pubsys.partner, log: console.log });
    } else {
        console.log(`Partner: ${config.partnerUrl}  |  callback: ${config.publicUrl}/update`);
    }
    console.log('Odkazy pro tablety vytvoříte příkazem: npm run tables');
});

function shutdown() {
    console.log('Ukončuji server…');
    pubsys.stop().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
