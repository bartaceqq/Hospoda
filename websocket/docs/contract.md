# PubSys – společný komunikační kontrakt (schemaVersion 1)

Platí pro obě aplikace:

| Aplikace | Skupina | Výchozí port | Role |
|---|---|---|---|
| `pubsys-websocket` | WebSocket | 3001 | tablety u stolů, vytváří objednávky |
| `pubsys-webhook` | Webhook | 3000 | obsluha, **autorita pro stav objednávky** |

Aplikace jsou samostatné procesy s vlastní SQLite databází. Komunikují **jen přes HTTP** podle tohoto dokumentu,
nikdy přes sdílenou databázi ani importem kódu.

## 1. Společná obálka události

Každý požadavek mezi servery má stejnou obálku:

```json
{
    "eventId": "3f0c2b9e-4a51-4f43-9a0e-1d2a7a3c9b10",
    "eventType": "order.created",
    "schemaVersion": 1,
    "timestamp": "2026-12-05T17:00:00.000Z",
    "data": { }
}
```

| Pole | Typ | Povinné | Význam |
|---|---|---|---|
| `eventId` | string (UUID v4) | ano | Unikátní ID **události**. Při opakovaném doručení se NEMĚNÍ – příjemce podle něj pozná duplicitu. |
| `eventType` | string | ano | `order.created`, `order.status_changed`, `waiter.called` |
| `schemaVersion` | number | ano | Zatím vždy `1`. Při nekompatibilní změně se zvýší. |
| `timestamp` | string (ISO 8601, UTC) | ano | Kdy událost vznikla (ne kdy byla odeslána). |
| `data` | object | ano | Obsah podle typu události. |

Peníze jsou vždy **celá čísla v haléřích** (`24900` = 249,00 Kč), měna `CZK`.

## 2. Podpis (HMAC-SHA256)

Všechny požadavky v obou směrech jsou podepsané sdíleným klíčem `WEBHOOK_SECRET`
(proměnná prostředí, stejná hodnota na obou serverech, **nikdy v gitu**).

```
X-Webhook-Signature: sha256=<hex>
<hex> = HMAC_SHA256(klíč = WEBHOOK_SECRET, zpráva = PŮVODNÍ bajty těla požadavku)
```

- Podepisuje se přesně ten řetězec, který se posílá jako tělo. Odesílatel tedy nejdřív udělá `JSON.stringify`, výsledek podepíše a pošle.
- Příjemce ověřuje podpis nad **surovým tělem**, nikdy nad znovu serializovaným objektem (`JSON.stringify(req.body)` může dát jiné bajty).
- Porovnání musí být v konstantním čase (`crypto.timingSafeEqual`).
- Chybějící nebo neplatný podpis → `401 Unauthorized`, událost se nezpracuje.
- Volitelná informační hlavička `X-Event-Id` obsahuje kopii `eventId`.

Referenční implementace (Node.js):

```javascript
const crypto = require('node:crypto');

function sign(rawBody, secret) {
    return 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

function verify(rawBody, header, secret) {
    const expected = Buffer.from(sign(rawBody, secret));
    const received = Buffer.from(String(header || ''));
    return expected.length === received.length && crypto.timingSafeEqual(expected, received);
}

// Express – zachování surového těla:
app.use(express.json({ verify: (req, res, buf) => { req.rawBody = buf; } }));
```

Testovací vektor pro ověření vlastní implementace: klíč `test-secret`, tělo `{"hello":"pubsys"}` →
`sha256=c498b10f51d2e5f082618b26705d15cf1442e3a51b65400c2d7c2b70e23c69d9`.

## 3. Vytvoření objednávky – `POST {PARTNER_URL}/order`

Směr: WebSocket server → Webhook server.

```json
{
    "eventId": "unique-event-uuid",
    "eventType": "order.created",
    "schemaVersion": 1,
    "timestamp": "2026-12-05T17:00:00.000Z",
    "data": {
        "id": "unique-order-uuid",
        "tableId": 4,
        "callbackUrl": "http://localhost:3001/update",
        "items": [
            { "productId": 28, "name": "Hovězí burger", "quantity": 2, "unitPrice": 24900, "note": "Bez cibule" }
        ],
        "currency": "CZK",
        "total": 49800,
        "status": "pending"
    }
}
```

| Pole `data` | Typ | Povinné | Poznámka |
|---|---|---|---|
| `id` | string (UUID) | ano | ID objednávky, platí v obou systémech |
| `tableId` | integer ≥ 1 | ano | číslo stolu |
| `callbackUrl` | string | ano | kam posílat `order.status_changed`. Partner ji **musí ověřit proti seznamu povolených adres** (`ALLOWED_CALLBACK_URLS`) |
| `items[]` | array (≥ 1) | ano | `productId`, `name`, `quantity` (≥ 1), `unitPrice` (haléře), `note` (string, může být prázdný) |
| `currency` | `"CZK"` | ano | |
| `total` | integer | ano | = Σ `quantity × unitPrice`, spočítal backend WebSocket serveru |
| `status` | `"pending"` | ano | počáteční stav, verze 1 |

Odpovědi partnera:

| Kód | Význam | Co udělá WebSocket server |
|---|---|---|
| `202 Accepted` | objednávka je **bezpečně uložená** a přijatá ke zpracování | označí jako předanou obsluze |
| `202` s `"duplicate": true` | objednávku už má (předchozí pokus prošel) | totéž – žádná duplicita |
| `409 Conflict` | (alternativa k duplicitě) | bere jako úspěch |
| `400`, `401`, `403`, `404`, `422` | trvalá chyba (špatná data, podpis…) | **neopakuje**, objednávku označí jako nepředanou |
| `408`, `429`, `5xx`, timeout, síťová chyba | dočasná chyba | opakuje se stejným `eventId` (viz mechaniky) |

Partner má odpovídat rychle (do 5 s) – jen uložit a vrátit 202, žádné dlouhé zpracování v požadavku.

## 4. Změna stavu – `POST {callbackUrl}` (u nás `/update`)

Směr: Webhook server → WebSocket server. Posílá se při **každé** změně stavu.

```json
{
    "eventId": "unique-event-uuid",
    "eventType": "order.status_changed",
    "schemaVersion": 1,
    "timestamp": "2026-12-05T17:05:00.000Z",
    "data": { "orderId": "unique-order-uuid", "status": "preparing", "version": 2 }
}
```

| Pole `data` | Typ | Povinné | Poznámka |
|---|---|---|---|
| `orderId` | string | ano | `data.id` z `order.created` |
| `status` | string | ano | jeden ze stavů níže |
| `version` | integer | ano | **roste o 1 s každou změnou** stavu. Vytvořená objednávka má verzi 1, první změna = 2 |

Stavy:

| Hodnota | Zákazník vidí |
|---|---|
| `pending` | Čeká na potvrzení |
| `accepted` | Objednávka přijata |
| `preparing` | Připravuje se |
| `ready` | Připraveno |
| `delivering` | Nese se ke stolu (na tabletu vyskočí oznámení) |
| `delivered` | Doručeno |
| `cancelled` | Zrušeno |

Odpovědi WebSocket serveru:

| Kód | Tělo | Význam pro partnera |
|---|---|---|
| `200` | `{"result":"applied", …}` | změna provedena |
| `200` | `{"result":"duplicate", …}` | stejné `eventId` už bylo zpracováno – neopakovat |
| `200` | `{"result":"stale", …}` | verze je starší nebo stejná jako aktuální – ignorováno, neopakovat |
| `400` | `{"error":{…}}` | nevalidní událost – neopakovat, opravit odesílání |
| `401` | | špatný podpis – zkontrolovat `WEBHOOK_SECRET` |
| `404` | | objednávku neznáme – neopakovat donekonečna |
| `5xx` / timeout | | dočasná chyba – opakovat se **stejným** `eventId` |

## 5. Přivolání obsluhy – `POST {PARTNER_URL}/waiter-call`

Směr: WebSocket server → Webhook server. Stejné podepisování i fronta jako u objednávek.

```json
{
    "eventId": "…", "eventType": "waiter.called", "schemaVersion": 1, "timestamp": "…",
    "data": { "id": "call-uuid", "tableId": 4, "reason": "service", "createdAt": "2026-12-05T17:10:00.000Z" }
}
```

`reason`: `service` (přivolání obsluhy) nebo `bill` (chceme platit). Odpověď `202 Accepted`.

## 6. Zdraví – `GET /health`

Oba servery vracejí `200 {"ok":true,…}`. WebSocket server se partnera ptá každých 15 s
a podle toho ukazuje zákazníkům, zda je obsluha dostupná.

## 7. Ruční konfigurace (jen když nefunguje automatické nalezení)

| WebSocket server (`.env`) | Webhook server (`.env`) |
|---|---|
| `PUBLIC_URL=http://192.168.1.20:3001` | `ALLOWED_CALLBACK_URLS=http://192.168.1.20:3001/update` |
| `PARTNER_URL=http://192.168.1.30:3000` | |
| `WEBHOOK_SECRET=<stejný klíč>` | `WEBHOOK_SECRET=<stejný klíč>` |

## 8. Automatické nalezení v místní síti (UDP)

Webhook server každé 2 s pošle UDP broadcast na port `41234` (`DISCOVERY_PORT`) každé skutečné síťové karty:

```json
{ "service": "pubsys-webhook", "port": 3000, "signature": "sha256=<hex>" }
```

`signature` = HMAC-SHA256(`WEBHOOK_SECRET`, řetězec `pubsys-webhook:3000`). WebSocket server přijme jen platný podpis,
IP adresu vezme z odesílatele paketu a sestaví `PARTNER_URL` i svou `callbackUrl`.
Webhook server (je-li `ALLOWED_CALLBACK_URLS` prázdné) přijme `callbackUrl` jen tehdy, když míří na `/update`
počítače, ze kterého podepsaná objednávka přišla. Ruční nastavení z kap. 7 má vždy přednost.
