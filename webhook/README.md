# PubSys – Webhook (aplikace obsluhy)

> **Tato složka (`webhook/`) patří skupině Webhook (obsluha).** Zákaznická aplikace pro tablety u stolů je ve složce [`../websocket/`](../websocket/).

Školní projekt WA, SPŠE Ječná, 4. ročník, 2026/2027.
Aplikace obsluhy je **autorita pro stav objednávky**: přijímá podepsané objednávky a přivolání obsluhy od WebSocket serveru, zobrazuje je personálu na baru i v kuchyni, hlídá povolené přechody stavů a spolehlivě posílá změny zpět přes podepsané webhooky.

## Technologie

Node.js (≥ 22.13), JavaScript (CommonJS na serveru, ES moduly v prohlížeči), Express 5, SQLite přes vestavěný modul `node:sqlite`, nativní `fetch()`, `node:crypto` (HMAC-SHA256, UUID, tokeny), `node:test`, HTML5, CSS3, vanilla JS a lokální fonty `@fontsource/barlow-condensed` + `@fontsource/source-sans-3`. Žádný build krok, žádný framework.

## Spuštění

```bash
npm install
npm run setup -- nase-tajne-heslo   # stejné heslo jako skupina WebSocket; nastaví i STAFF_PIN
npm start                           # port 3000, v síti se ohlásí sám
```

Po spuštění otevřete v prohlížeči (na tabletu nebo počítači):

```text
http://<IP-serveru>:3000/
```

Pokud v `.env` není nastaven `STAFF_PIN` (a server běží v režimu `development`), server při startu vygeneruje náhodný 4místný PIN a vypíše ho do konzole.

### Změna stavu z příkazové řádky (vývoj / testování)

```bash
npm run status                       # výpis objednávek
npm run status -- <orderId> accepted # další povolený stav podle stavového automatu
npm run status -- last preparing
```

## Jak aplikaci používá obsluha

1. **Přihlášení:** Obsluha zadá `STAFF_PIN` (klávesnicí nebo dotykovou číselnou klávesnicí). Relace je uložená v prohlížeči jako náhodný Bearer token; po neúspěšných pokusech se přihlášení dočasně uzamkne.
2. **Tabule objednávek (`Objednávky`):**
   - Sloupce podle stavu: `Nové` → `Přijaté` → `Připravuje se` → `Připraveno` → `Nese se` (volitelně lze zapnout i `Doručené` a `Zrušené`).
   - Nahoře lze přepínat stanici **Vše / Bar / Kuchyně** (nápoje vs. jídlo) a vyhledávat podle čísla stolu, názvu položky nebo poznámky.
   - Každá karta ukazuje číslo stolu, položky včetně zvýrazněných poznámek, odhad doby přípravy a dobu čekání. Dlouho čekající objednávky (ve stavech `accepted`, `preparing`, `ready`) se zvýrazní a automaticky posunou nahoru.
   - Velká tlačítka nabízí **jen povolené přechody** stavového automatu; zrušení vyžaduje dvojité klepnutí pro potvrzení.
3. **Přivolání obsluhy (`Přivolání`):**
   - Aktivní přivolání (`Chceme platit` s vyšší prioritou, `Přivolat obsluhu`) jsou vidět jak v horním rychlém pruhu nad tabulí objednávek, tak v samostatné záložce, kde je lze jedním klepnutím označit jako **Vyřízeno**.
4. **Historie webhooků (`Webhooky`):**
   - Přehled všech odchozích událostí `order.status_changed`, rozbalitelná historie každého jednotlivého pokusu (HTTP kód, trvání, chyba) a tlačítko **Zkusit znovu** pro ruční opakování selhaných webhooků se stejným `eventId`.
5. **Statistiky (`Statistiky`):**
   - Dnešní tržba (pouze z doručených objednávek), průměrná doba od přijetí po doručení, počty objednávek podle stavu, nejprodávanější položky a počty čekajících/selhaných webhooků.

## Konfigurace (`.env`)

| Proměnná | Výchozí | Význam |
|---|---|---|
| `NODE_ENV` | `development` | `development` nebo `production` |
| `HOST` / `PORT` | `0.0.0.0` / `3000` | rozhraní a port HTTP serveru |
| `WEBHOOK_SECRET` | – | sdílený klíč HMAC-SHA256 (stejný jako u WebSocket serveru) |
| `STAFF_PIN` | ve vývoji náhodný | PIN pro přihlášení obsluhy (v produkci povinný) |
| `ALLOWED_CALLBACK_URLS` | automaticky | seznam povolených callback URL (čárkou); prázdné = automaticky zpět na odesílatele |
| `DEV_API_TOKEN` | – | hlavička `X-Dev-Token` pro `/orders` a `/waiter-calls`; v produkci bez tokenu vypnuto (`404`) |
| `DB_PATH` | `./data/pubsys-webhook.db` | cesta k SQLite databázi |
| `WEBHOOK_TIMEOUT_MS` | `5000` | timeout odchozího webhooku (ms) |
| `RETRY_BASE_MS` / `RETRY_MAX_MS` | `2000` / `300000` | počáteční a maximální prodleva exponenciálního backoffu |
| `WAIT_THRESHOLD_MIN` | podle stavu (5 / 15 / 5 min) | volitelné jednotné přepsání prahu pro zvýraznění dlouho čekajících objednávek |

## Dokumentace

- [`docs/contract.md`](docs/contract.md) – společný komunikační kontrakt s WebSocket skupinou (formát obálky, HMAC podpis, stavy, UDP objevování)
- [`docs/api.md`](docs/api.md) – kompletní popis HTTP rozhraní obsluhy (`/api/staff/*`), SSE událostí a autentizace
- [`docs/mechanics.md`](docs/mechanics.md) – stavový automat, persistentní outbox s backoffem, pořadí verzí, dělení bar/kuchyně a prioritizace

## Testy

```bash
npm test
```

Testy používají `node:test`, databázi v paměti (`:memory:`) a tichý režim (`QUIET=1`). Ověřují stavový automat, opakované doručování se stejným `eventId`, neopakování trvalých chyb, striktní pořadí verzí, přežití restartu, autentizaci včetně omezení pokusů o PIN, dělení bar/kuchyně, přivolání, statistiky i migraci starší SQLite databáze.

## Struktura

```text
webhook/
├── server.js               spuštění serveru, výpis PINu a UDP ohlášení
├── src/
│   ├── app.js              Express aplikace, routy a propojení modulů
│   ├── auth.js             přihlášení PINem, Bearer relace a omezení chybných pokusů
│   ├── config.js           načtení .env a výchozích hodnot
│   ├── db.js               SQLite schéma, transakce a migrace starších DB
│   ├── delivery.js         persistentní outbox, exponenciální backoff, pořadí verzí, historie pokusů
│   ├── discovery.js        UDP broadcast pro automatické nalezení WebSocket serverem
│   ├── events.js           Server-Sent Events (živé aktualizace do prohlížeče)
│   ├── kitchen.js          rozdělení bar/kuchyně, odhad přípravy, čekání a prioritizace
│   ├── network.js          výběr reálných LAN rozhraní
│   ├── signature.js        HMAC-SHA256 podpis a ověření v konstantním čase
│   ├── stats.js            tržby, počty podle stavu, nejprodávanější položky, průměrná doba
│   ├── status-machine.js   stavový automat objednávky a povolené přechody
│   └── validate.js         validace příchozích událostí podle kontraktu
├── public/                 webové rozhraní obsluhy (HTML, CSS, vanilla JS, SVG ikony)
├── scripts/
│   ├── setup.js            příprava .env (WEBHOOK_SECRET + STAFF_PIN)
│   └── set-status.js       CLI nástroj pro změnu stavu (`npm run status`)
├── test/                   automatické testy (`node:test`)
├── docs/
│   ├── contract.md         společný protokol obou aplikací
│   ├── api.md              dokumentace API obsluhy
│   └── mechanics.md        popis netriviálních mechanik
└── TODO.md                 náměty na budoucí rozšíření
```
