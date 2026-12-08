const dgram = require('node:dgram');
const { verify } = require('./signature');
const { addressFor } = require('./network');

// Automatické nalezení partnera v místní síti: Webhook server každé 2 s pošle UDP broadcast
// (docs/contract.md, kap. 8) a my z něj zjistíme jeho IP a port. Přijímáme jen oznámení
// podepsané naším WEBHOOK_SECRET, takže se nespojíme se skupinou u vedlejšího stolu.
function readBeacon(message, secret) {
    try {
        const { service, port, signature } = JSON.parse(message);
        if (service !== 'pubsys-webhook' || !Number.isInteger(port)) return null;
        if (!verify(`${service}:${port}`, signature, secret)) return null;
        return { port };
    } catch {
        return null;
    }
}

function startDiscovery({ config, partner, log }) {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

    socket.on('message', (message, sender) => {
        const beacon = readBeacon(message, config.webhookSecret);
        if (!beacon) return;
        const url = `http://${sender.address}:${beacon.port}`;
        // Dokud současná adresa funguje, neměníme ji (partner může být vidět přes víc sítí)
        if (url === config.partnerUrl || (config.discovered && partner.status().online)) return;

        config.discovered = true;
        config.partnerUrl = url;
        if (config.publicAuto) config.publicUrl = `http://${addressFor(sender.address)}:${config.port}`;
        log(`[discovery] partner nalezen na ${url}, naše callback adresa ${config.publicUrl}/update`);
        partner.checkHealth();
    });

    socket.on('error', (err) => log(`[discovery] nefunguje (${err.message}) – nastavte PARTNER_URL ručně`));
    socket.bind(config.discoveryPort);
    return () => socket.close();
}

module.exports = { startDiscovery, readBeacon };
