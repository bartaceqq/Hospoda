# PubSys – WebSocket protokol tabletu

Spojení: `ws://<server>:3001/ws` (na HTTPS `wss://`). WebSocket server běží na **stejném HTTP serveru** jako Express.
Server: knihovna `ws`. Klient: nativní `WebSocket` v prohlížeči (`public/js/socket.js`).

Každá zpráva je JSON ve tvaru:

```json
{ "type": "nazev.zpravy", "data": { } }
```

Pole `data` může u některých zpráv chybět (např. `ping`). Maximální velikost zprávy od klienta je 4 KB.

## Přehled zpráv

| Typ | Směr | Kdy |
|---|---|---|
| `session.authenticate` | klient → server | hned po otevření spojení |
| `session.authenticated` | server → klient | token je platný, spojení je přiřazené ke stolu |
| `orders.snapshot` | server → klient | po přihlášení, na žádost `orders.sync`, po uzavření návštěvy |
| `orders.sync` | klient → server | klient chce znovu kompletní stav |
| `order.created` | server → klient | u stolu vznikla nová objednávka (i z jiného tabletu téhož stolu) |
| `order.updated` | server → klient | změna stavu nebo stavu předání obsluze |
| `partner.status` | server → klient | obsluha (partnerský server) se stala dostupnou / nedostupnou |
| `waiter.called` | server → klient | někdo u stolu přivolal obsluhu |
| `session.visit_closed` | server → klient | obsluha uzavřela návštěvu (např. po zaplacení) |
| `ping` / `pong` | klient → server / server → klient | aplikační heartbeat |
| `error` | server → klient | chyba |

## Autorizace

Každý tablet má **náhodný token** (24 bajtů, base64url) vázaný na konkrétní stůl. Server ukládá jen SHA-256 otisk tokenu.
Číslo stolu klient **nikdy neposílá** – server ho zjistí z tokenu. Změnou čísla v URL se tedy nelze dostat k cizímu stolu.

Token vytvoří obsluha příkazem `npm run tables`, který vypíše odkazy `http://…/?token=…`.
Tablet odkaz otevře jednou, token si uloží do `localStorage` a z adresy ho hned odstraní.

1. Klient otevře spojení.
2. **Do 5 sekund** musí poslat:

```json
{ "type": "session.authenticate", "data": { "token": "Xq3…" } }
```

| Pole | Typ | Povinné |
|---|---|---|
| `data.token` | string (16–128 znaků) | ano |

3. Při platném tokenu server odpoví `session.authenticated` a hned po něm `orders.snapshot`:

```json
{ "type": "session.authenticated", "data": { "tableId": 4, "tableName": "Stůl 4" } }
```

4. Při neplatném tokenu server pošle `error` s kódem `unauthorized` a spojení zavře kódem **4001**.
   Klient se pak už znovu nepřipojuje a ukáže obrazovku „Tablet není přiřazen ke stolu“.

Do přihlášení server přijme jen `session.authenticate`, cokoli jiného = `error unauthorized` + zavření 4001.

## Zprávy podrobně

### `orders.snapshot` (server → klient)

Kompletní stav aktuální návštěvy stolu. Klient jím **nahradí** vše, co měl.

```json
{
    "type": "orders.snapshot",
    "data": {
        "tableId": 4,
        "visitId": "b9d1…",
        "orders": [ { "…": "objekt objednávky, viz níže" } ],
        "totalSpent": 81400,
        "partner": { "online": true, "pendingDeliveries": 0 }
    }
}
```

`totalSpent` = součet objednávek návštěvy kromě zrušených (haléře). `partner.online` může být `null` (zatím nezjištěno).

### Objekt objednávky

```json
{
    "id": "16982d34-11ea-46ca-9225-a01eecc8dbcb",
    "shortId": "16982D",
    "tableId": 4,
    "status": "preparing",
    "statusLabel": "Připravuje se",
    "version": 2,
    "deliveryState": "delivered",
    "total": 56500,
    "currency": "CZK",
    "createdAt": "2026-12-05T18:17:02.120Z",
    "updatedAt": "2026-12-05T18:19:40.551Z",
    "items": [
        { "productId": 1, "name": "Pilsner Urquell 12°", "quantity": 2, "unitPrice": 6900, "note": "" }
    ]
}
```

`status` = stav objednávky (autorita je obsluha). `deliveryState` = technický stav předání obsluze:

| `deliveryState` | Význam | Co ukáže tablet |
|---|---|---|
| `queued` | uloženo, čeká na odeslání | „zatím nebyla předána obsluze“ |
| `retrying` | obsluha nedostupná, opakujeme | totéž |
| `delivered` | obsluha potvrdila přijetí (HTTP 202) | nic navíc |
| `failed` | obsluha objednávku trvale odmítla | „přivolejte prosím obsluhu“ |

### `orders.sync` (klient → server)

Bez dat. Server odpoví `orders.snapshot`.

### `order.created` (server → klient)

```json
{ "type": "order.created", "data": { "order": { "…": "objekt objednávky" } } }
```

### `order.updated` (server → klient)

```json
{
    "type": "order.updated",
    "data": {
        "orderId": "16982d34-…",
        "tableId": 4,
        "status": "delivering",
        "statusLabel": "Nese se ke stolu",
        "version": 5,
        "deliveryState": "delivered",
        "order": { "…": "celý aktuální objekt objednávky" }
    }
}
```

Povinná pole: `orderId`, `tableId`, `status`, `version`, `order`. Klient ignoruje zprávu s nižší `version`,
než jakou už zná. Při `status = delivering` tablet zobrazí oznámení „Vaše objednávka se nese ke stolu“.

### `partner.status` (server → klient, všem tabletům)

```json
{ "type": "partner.status", "data": { "online": false, "pendingDeliveries": 1 } }
```

### `waiter.called` (server → klient)

```json
{ "type": "waiter.called", "data": { "id": "…", "tableId": 4, "reason": "bill", "label": "Chceme platit", "createdAt": "…" } }
```

### `session.visit_closed` (server → klient)

`{ "type": "session.visit_closed", "data": { "tableId": 4 } }` – hned po ní přijde nový (prázdný) `orders.snapshot`.

### `error` (server → klient)

```json
{ "type": "error", "data": { "code": "unknown_type", "message": "Neznámý typ zprávy: xyz" } }
```

| `code` | Kdy | Spojení |
|---|---|---|
| `unauthorized` | neplatný token / zpráva před přihlášením | zavřeno 4001 |
| `already_authenticated` | druhé `session.authenticate` | zůstává |
| `invalid_json` | zpráva není JSON | zůstává |
| `unknown_type` | neznámý `type` | zůstává |

## Izolace stolů

Server drží „místnosti“ sám, protože `ws` je nemá:

```javascript
const tableConnections = new Map(); // tableId -> Set<WebSocket>
```

Po přihlášení se spojení přidá do množiny svého stolu, po zavření se odebere (prázdná množina se smaže).
`sendToTable(tableId, …)` posílá jen spojením v množině daného stolu – tablet stolu 5 nikdy nedostane objednávku stolu 4.
Jediná zpráva pro všechny je `partner.status`, která neobsahuje data žádného stolu.

## Heartbeat

Dvě vrstvy, protože prohlížeč neumí poslat protokolový ping:

1. **Server → klient (protokolový ping/pong)**: server každých 30 s (`HEARTBEAT_MS`) pošle WebSocket ping.
   Prohlížeč odpoví pongem automaticky. Spojení, které do dalšího kola neodpoví, server ukončí (`terminate`)
   a odebere ze stolu.
2. **Klient → server (aplikační)**: tablet každých 25 s pošle `{ "type": "ping" }` a čeká na `{ "type": "pong" }`.
   Když do 10 s nepřijde, spojení zavře a začne se znovu připojovat. Tak tablet pozná „mrtvé“ spojení
   (např. vypnutá Wi-Fi), které by jinak vypadalo jako otevřené.

## Odpojení a znovupřipojení

- Indikátor v horní liště: zelená = Připojeno, žlutá = Připojování / Obnovuji spojení, červená = Bez spojení.
- Po ztrátě spojení klient zkouší znovu za 1 s, 2 s, 4 s, 8 s, pak nejvýš každých 15 s (±20 % náhody,
  aby se po výpadku Wi-Fi všechny tablety nepřipojily ve stejnou milisekundu).
- Okamžitý pokus také při události `online` (vrátila se síť) a při návratu tabletu ze spánku (`visibilitychange`).
- Kód zavření 4001 (neplatný token) se neopakuje.
- Mezitím může zákazník dál procházet nabídku a plnit košík (košík je v `localStorage`).

## Synchronizace po připojení

Po každém (znovu)přihlášení server sám pošle `orders.snapshot` s kompletním stavem z databáze.
Klient nic nedopočítává ani neslučuje – snapshot je pravda. Změny, které proběhly během výpadku spojení
(např. obsluha mezitím změnila stav), se tak na tabletu objeví hned po připojení. Žádný HTTP polling se nepoužívá.
