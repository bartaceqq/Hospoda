// Vytvoří .env se společným heslem a PINem pro obsluhu:
//   npm run setup -- nase-tajne-heslo [pin]
// Obě skupiny musí zadat STEJNÉ heslo. Bez parametrů se hodnoty vygenerují náhodně.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.join(__dirname, '..');
const file = path.join(root, '.env');
const secret = process.argv[2] || crypto.randomBytes(16).toString('hex');
const pinArg = process.argv[3];

if (!/^[\w.-]{8,}$/.test(secret)) {
    console.error('Heslo musí mít aspoň 8 znaků: písmena bez diakritiky, číslice, . _ -');
    process.exit(1);
}

if (pinArg !== undefined && !/^\S{4,32}$/.test(pinArg)) {
    console.error('PIN musí mít 4 až 32 znaků bez mezer.');
    process.exit(1);
}

let content = fs.readFileSync(fs.existsSync(file) ? file : path.join(root, '.env.example'), 'utf8');

if (/^WEBHOOK_SECRET=.*$/m.test(content)) {
    content = content.replace(/^WEBHOOK_SECRET=.*$/m, `WEBHOOK_SECRET=${secret}`);
} else {
    content += `\nWEBHOOK_SECRET=${secret}\n`;
}

const existingPin = content.match(/^STAFF_PIN=(.*)$/m)?.[1]?.trim() || '';
const pin = pinArg || existingPin || String(crypto.randomInt(1000, 10000));

if (/^STAFF_PIN=.*$/m.test(content)) {
    content = content.replace(/^STAFF_PIN=.*$/m, `STAFF_PIN=${pin}`);
} else {
    content += `\nSTAFF_PIN=${pin}\n`;
}

fs.writeFileSync(file, content);
console.log(`.env připraven.`);
console.log(`PIN obsluhy:  ${pin}`);
console.log(`Druhá skupina spustí:  npm run setup -- ${secret}`);
