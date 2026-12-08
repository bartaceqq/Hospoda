const { readConfig } = require('./src/config');
const { createApp } = require('./src/app');
const { startAnnouncing } = require('./src/discovery');

const config = readConfig();
if (!config.webhookSecret) console.warn('POZOR: není nastaven WEBHOOK_SECRET – viz .env.example');

const { app } = createApp(config);

app.listen(config.port, config.host, () => {
    console.log(`PubSys Webhook (prototyp) běží na http://${config.host}:${config.port}`);
    if (config.discovery && config.webhookSecret) {
        startAnnouncing({ config, log: console.log });
        console.log('Ohlašuji se v místní síti – WebSocket server nás najde sám.');
    }
});
