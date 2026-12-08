// Vygeneruje přístupové odkazy pro tablety.
//   npm run tables            – tokeny jen pro stoly, které ho ještě nemají
//   npm run tables -- --reset – nové tokeny pro všechny stoly (staré přestanou platit)
//   npm run tables -- 4       – nový token jen pro stůl 4
const fs = require('node:fs');
const path = require('node:path');
const { readConfig } = require('../src/config');
const { openDatabase } = require('../src/db');
const { issueToken } = require('../src/tables');
const { lanAddress } = require('../src/network');

const config = readConfig();
const db = openDatabase(config.dbPath);
const args = process.argv.slice(2);
// Tablety jsou jiná zařízení, v odkazu proto musí být IP v síti, ne localhost
const baseUrl = process.env.PUBLIC_URL || `http://${lanAddress()}:${config.port}`;
const reset = args.includes('--reset');
const only = args.filter((a) => /^\d+$/.test(a)).map(Number);

const tables = db.prepare('SELECT id, name, token_hash FROM tables ORDER BY id').all();
const lines = [];

for (const table of tables) {
    const wanted = only.length ? only.includes(table.id) : (reset || !table.token_hash);
    if (!wanted) continue;
    const token = issueToken(db, table.id);
    lines.push(`${table.name.padEnd(8)} ${baseUrl}/?token=${token}`);
}

if (lines.length === 0) {
    console.log('Všechny stoly už token mají. Pro nové tokeny použijte: npm run tables -- --reset');
} else {
    console.log('Odkaz otevřete jednou na tabletu – token se uloží a z adresy zmizí.\n');
    console.log(lines.join('\n'));
    const file = path.join(path.dirname(config.dbPath), 'tablet-links.txt');
    fs.appendFileSync(file, `# ${new Date().toISOString()}\n${lines.join('\n')}\n`);
    console.log(`\nUloženo také do ${file} (soubor není v gitu).`);
}
db.close();
