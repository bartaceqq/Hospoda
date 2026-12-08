const dgram = require('node:dgram');
const { sign } = require('./signature');
const { lanInterfaces } = require('./network');

// Ohlašuje náš server v místní síti, aby ho WebSocket server našel sám (docs/contract.md, kap. 8)
function broadcastAddress({ address, netmask }) {
    const mask = netmask.split('.').map(Number);
    return address.split('.').map((part, i) => (Number(part) | (255 - mask[i])) & 255).join('.');
}

function beacon(config) {
    const service = 'pubsys-webhook';
    return JSON.stringify({ service, port: config.port, signature: sign(`${service}:${config.port}`, config.webhookSecret) });
}

function startAnnouncing({ config, log }) {
    const socket = dgram.createSocket('udp4');
    let timer = null;
    socket.on('error', (err) => log(`[discovery] ${err.message}`));
    socket.bind(0, () => {
        socket.setBroadcast(true);
        const send = () => {
            // Adresy zjišťujeme pokaždé znovu – počítač může mezitím přejít na jinou Wi-Fi
            for (const iface of lanInterfaces()) {
                socket.send(beacon(config), config.discoveryPort, broadcastAddress(iface), () => {});
            }
        };
        send();
        timer = setInterval(send, 2000);
    });
    return () => { clearInterval(timer); socket.close(); };
}

module.exports = { startAnnouncing, broadcastAddress, beacon };
