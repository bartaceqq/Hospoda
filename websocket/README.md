# PubSys – WebSocket (zákaznická aplikace)

> **Tato složka (`websocket/`) patří skupině WebSocket (zákaznické tablety).** Druhá skupina pracuje ve složce [`../webhook/`](../webhook/).

Školní projekt WA, SPŠE Ječná, 4. ročník, 2026/2027.
Digitální objednávkový systém pro hospodu: tablet u stolu → objednávka → obsluha → živé sledování stavu.

Tato aplikace je **zákaznická část** (skupina WebSocket): jídelní lístek, košík, odeslání objednávky,
příjem webhooků od obsluhy a živé aktualizace na tablet přes WebSocket.
Aplikaci obsluhy vyvíjí partnerská skupina (`../webhook`).

## Technologie

Node.js (≥ 22.13, doporučeno aktuální LTS), JavaScript (CommonJS na serveru, ES moduly v prohlížeči), Express 5,
`ws`, nativní `fetch()`, SQLite přes vestavěný modul `node:sqlite`, `node:crypto` (HMAC, UUID), `node:test`,
HTML5, CSS3, vanilla JS. Žádný build krok, žádný framework.

## Spuštění

```bash
npm install
npm run setup -- nase-tajne-heslo   # stejné heslo jako skupina Webhook
npm run tables                      # odkazy pro tablety (s IP tohoto počítače)
npm start                           # partnera si v síti najde sám
```

Odkaz `http://<IP>:3001/?token=…` otevřete na tabletu jednou – token se uloží a z adresy zmizí.
Změnu stavu zkouší skupina Webhook: `npm run status -- last delivering`.
Sítě a řešení potíží: [`../README.md`](../README.md).

## Konfigurace (`.env`)

| Proměnná | Výchozí | Význam |
|---|---|---|
| `PORT` / `HOST` | `3001` / `0.0.0.0` | kde server poslouchá |
| `PUBLIC_URL` | automaticky | adresa, na které nás vidí partner; `callbackUrl = PUBLIC_URL/update` |
| `PARTNER_URL` | automaticky | adresa partnerského serveru (vyplnit jen při potížích) |
| `WEBHOOK_SECRET` | – | sdílený klíč HMAC (povinný, jinak se webhooky odmítají) |
| `ADMIN_TOKEN` | – | klíč pro `/api/admin/*`; prázdný = admin endpointy vypnuté |
| `DB_PATH` | `data/pubsys.db` | SQLite databáze (relativně ke složce aplikace) |
| `PARTNER_TIMEOUT_MS` | `5000` | timeout požadavku na partnera |
| `RETRY_BASE_MS` / `RETRY_MAX_MS` | `2000` / `300000` | backoff opakování |

Ruční nastavení IP je potřeba jen tehdy, když síť blokuje broadcast (`docs/contract.md`, kap. 7).

## HTTP rozhraní

| Metoda a cesta | Kdo | Popis |
|---|---|---|
| `GET /api/menu` | tablet | kategorie a produkty (ceny v haléřích) |
| `GET /api/session` | tablet (token) | stůl a aktuální návštěva |
| `POST /api/orders` | tablet (token) | `{ items: [{productId, quantity, note}], clientRequestId }` → `201` |
| `GET /api/orders` | tablet (token) | objednávky návštěvy (jednorázově, živě chodí přes WS) |
| `POST /api/waiter-calls` | tablet (token) | `{ reason: "service" \| "bill" }`, max. 1× za minutu |
| `POST /update` | partner (HMAC) | webhook `order.status_changed` |
| `GET /health` | kdokoli | stav serveru a dostupnost partnera |
| `POST /api/admin/tables/:id/close-visit` | obsluha (`X-Admin-Token`) | uzavře návštěvu stolu (po zaplacení) |
| `GET /api/admin/outbox` | obsluha (`X-Admin-Token`) | stav fronty odesílání |
| `ws://…/ws` | tablet | WebSocket, viz `docs/websocket.md` |

Chyby mají vždy tvar `{ "error": { "code": "…", "message": "česká hláška" } }`.

## Dokumentace

- `docs/contract.md` – společný kontrakt s partnerskou skupinou (formát událostí, podpis, stavy, kódy odpovědí)
- `docs/websocket.md` – WebSocket zprávy, autorizace, heartbeat, znovupřipojení
- `docs/mechanics.md` – netriviální mechaniky (outbox a opakování, deduplikace, verzování, izolace stolů, výpočet ceny)

## Struktura

```text
websocket/
├── server.js                 spuštění serveru
├── src/
│   ├── app.js                sestavení Express + WebSocket + fronty
│   ├── config.js             načtení .env a výchozích hodnot
│   ├── db.js                 SQLite schéma, transakce, ukázková data
│   ├── menu-data.js          jídelní lístek české hospody
│   ├── orders.js             menu, výpočet ceny, objednávky, zpracování webhooků
│   ├── partner.js            persistentní fronta (outbox), odesílání, opakování, health-check
│   ├── signature.js          HMAC-SHA256 podpis a ověření
│   ├── statuses.js           stavy objednávky a předání
│   ├── tables.js             tokeny tabletů, návštěvy
│   ├── ws.js                 WebSocket: autorizace, místnosti stolů, heartbeat
│   ├── errors.js             AppError
│   └── routes/
│       ├── api.js            REST API pro tablet
│       └── webhook.js        POST /update, ochrana admin endpointů
├── public/                   frontend tabletu (HTML, CSS, vanilla JS, ilustrace)
├── scripts/
│   ├── tables.js             generování odkazů pro tablety
│   └── generate-illustrations.js  vlastní SVG ilustrace produktů
├── test/                     node:test – API, webhooky, WebSocket, fronta
└── docs/
```

## Testy

```bash
npm test
```

Testy běží nad databází v paměti a s falešným partnerským serverem – nic dalšího není potřeba spouštět.

## Design

Tmavý industriální styl (grafit, krémová, olivová, hnědá, oranžová), primárně pro tablet na šířku (10–12"),
funguje i na telefonu (kategorie nahoře, košík jako vysouvací panel) a na počítači.
Písma Barlow Condensed a Source Sans 3 (licence SIL OFL) se servírují lokálně z `node_modules/@fontsource`,
tablet tak nepotřebuje internet. Ilustrace produktů jsou vlastní SVG kresby
(`scripts/generate-illustrations.js`) – žádné cizí fotografie, žádné licenční problémy. Lze je kdykoli nahradit
vlastními fotkami (sloupec `image` v tabulce `products`).

## Bezpečnost

- `.env`, databáze a vygenerované odkazy tabletů (`data/`) nejsou v gitu.
- Tokeny tabletů jsou v databázi jen jako SHA-256 otisk.
- Webhooky bez platného HMAC podpisu se odmítají (`401`).
- Callback URL neposílá klient – skládá ji server z `PUBLIC_URL`; partner ji ověřuje proti svému seznamu povolených adres.
