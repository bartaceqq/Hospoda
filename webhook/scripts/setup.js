// Vytvoří .env se společným heslem:  npm run setup -- nase-tajne-heslo
// Obě skupiny musí zadat STEJNÉ heslo. Bez parametru se vygeneruje náhodné.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.join(__dirname, '..');
const file = path.join(root, '.env');
const secret = process.argv[2] || crypto.randomBytes(16).toString('hex');

if (!/^[\w.-]{8,}$/.test(secret)) {
    console.error('Heslo musí mít aspoň 8 znaků: písmena bez diakritiky, číslice, . _ -');
    process.exit(1);
}

const current = fs.readFileSync(fs.existsSync(file) ? file : path.join(root, '.env.example'), 'utf8');
fs.writeFileSync(file, current.replace(/^WEBHOOK_SECRET=.*$/m, `WEBHOOK_SECRET=${secret}`));
console.log(`.env připraven. Druhá skupina spustí:  npm run setup -- ${secret}`);
