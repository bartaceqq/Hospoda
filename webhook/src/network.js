const os = require('node:os');

// Virtuální rozhraní (Docker, VPN, virtuální stroje) – přes ta se s partnerem v učebně nespojíme
const VIRTUAL = /docker|^br-|veth|virbr|tailscale|^tun|^wg|vmware|vmnet|virtualbox|vEthernet|WSL/i;

// IPv4 adresy skutečných síťových karet (Wi-Fi, kabel)
function lanInterfaces() {
    return Object.entries(os.networkInterfaces())
        .filter(([name]) => !VIRTUAL.test(name))
        .flatMap(([, list]) => list)
        .filter((i) => i.family === 'IPv4' && !i.internal);
}

const toNumber = (ip) => ip.split('.').reduce((n, part) => n * 256 + Number(part), 0) >>> 0;
const sameSubnet = (a, b, mask) => (toNumber(a) & toNumber(mask)) === (toNumber(b) & toNumber(mask));

// Pod jakou naší adresou nás uvidí počítač na adrese `host`
function addressFor(host) {
    if (host === 'localhost' || host.startsWith('127.')) return 'localhost';
    const all = lanInterfaces();
    const match = all.find((i) => /^[\d.]+$/.test(host) && sameSubnet(i.address, host, i.netmask));
    return (match || all[0])?.address || 'localhost';
}

// Adresa pro odkazy na tablety
const lanAddress = () => lanInterfaces()[0]?.address || 'localhost';

module.exports = { lanInterfaces, addressFor, lanAddress };
