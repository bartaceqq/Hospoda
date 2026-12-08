# PubSys Webhook – dokumentace HTTP rozhraní

Tento dokument popisuje všechny HTTP endpointy aplikace obsluhy (`webhook/`).
Formát zpráv mezi WebSocket a Webhook serverem je v [`contract.md`](contract.md).

## 1. Veřejné a kontraktové endpointy

| Metoda a cesta | Ochrana | Popis |
|---|---|---|
| `GET /health` | žádná | Vrátí `200 { "ok": true, "service": "pubsys-webhook" }`. |
| `POST /order` | HMAC (`X-Webhook-Signature`) | Přijme `order.created`, ověří `callbackUrl` proti `ALLOWED_CALLBACK_URLS` (nebo odesílateli), uloží objednávku idempotentně do SQLite, odpoví `202`. |
| `POST /waiter-call` | HMAC (`X-Webhook-Signature`) | Přijme `waiter.called` (`service` nebo `bill`), uloží do SQLite, odpoví `202`. |

## 2. Autentizace obsluhy

Všechny provozní endpointy pod `/api/staff/*` (kromě `POST /api/staff/login`) vyžadují hlavičku:

```http
Authorization: Bearer <token>
```

Token vznikne při přihlášení pomocí `STAFF_PIN`. V databázi (`staff_sessions`) je uložený jen jeho SHA-256 otisk a čas vypršení (výchozí platnost 12 hodin).

### `POST /api/staff/login`

Přihlášení obsluhy PINem. Po překročení limitu neúspěšných pokusů (výchozí 5 pokusů za 5 minut z jedné IP adresy) vrátí `429 Too Many Requests` s hlavičkou `Retry-After`.

Požadavek:
```json
{ "pin": "1234" }
```

Odpovědi:
- `200`: `{ "token": "<64 hex znaků>", "expiresAt": "2026-12-08T23:00:00.000Z" }`
- `401`: `{ "error": "Neplatný PIN. Zbývá pokusů: 4." }`
- `429`: `{ "error": "Příliš mnoho neúspěšných pokusů…", "retryAfterSec": 180 }`
- `503`: `{ "error": "STAFF_PIN není na serveru nastaven." }` (pouze v produkci bez nastaveného PINu)

### `GET /api/staff/session`

Ověří platnost aktuální relace.
- `200`: `{ "authenticated": true, "expiresAt": "…" }`
- `401`: neplatný nebo vypršelý token

### `POST /api/staff/logout`

Zruší aktuální token v databázi.
- `200`: `{ "ok": true }`

## 3. Objednávky

### `GET /api/staff/orders`

Vrátí seznam objednávek seřazený podle priority (dlouho čekající → stoly s přivoláním → nejstarší nejdříve; dokončené nakonec od nejnovějších).

Volitelné parametry dotazu:
- `station`: `all` | `bar` | `kitchen`
- `status`: jeden ze stavů `pending`, `accepted`, `preparing`, `ready`, `delivering`, `delivered`, `cancelled`
- `table`: číslo stolu (kladné celé číslo)
- `search`: textové vyhledávání (číslo stolu, ID objednávky, název položky, poznámka)
- `includeFinished`: `1` (výchozí) nebo `0` (skryje `delivered` a `cancelled`)

Odpověď `200`:
```json
{
  "orders": [
    {
      "id": "uuid",
      "tableId": 4,
      "status": "preparing",
      "statusLabel": "Připravuje se",
      "allowedTransitions": [
        { "status": "ready", "label": "Připraveno" },
        { "status": "cancelled", "label": "Zrušit" }
      ],
      "version": 3,
      "total": 49800,
      "currency": "CZK",
      "receivedAt": "2026-12-08T14:00:00.000Z",
      "updatedAt": "2026-12-08T14:03:00.000Z",
      "statusChangedAt": "2026-12-08T14:03:00.000Z",
      "deliveredAt": null,
      "items": [
        {
          "productId": 28,
          "name": "Hovězí burger",
          "quantity": 2,
          "unitPrice": 24900,
          "note": "Bez cibule",
          "station": "kitchen"
        }
      ],
      "stations": ["kitchen"],
      "estimatedPrepMin": 17,
      "waitingSeconds": 420,
      "waitingMinutes": 7,
      "statusWaitingMinutes": 4,
      "overdueThresholdMin": 17,
      "isOverdue": false,
      "activeCall": null,
      "priority": "normal",
      "deliveryStatus": "delivered"
    }
  ]
}
```

### `GET /api/staff/orders/:id`

Detail jedné objednávky spolu s jejími odchozími webhooky (`{ "order": {…}, "webhooks": […] }`). Neexistující objednávka → `404`.

### `PATCH /api/staff/orders/:id/status`

Změní stav objednávky podle stavového automatu. V **jedné transakci** zvýší `version` o 1, aktualizuje objednávku a zapíše událost `order.status_changed` do tabulky `webhook_outbox`.

Požadavek:
```json
{ "status": "accepted" }
```

Odpovědi:
- `200`: `{ "order": {…}, "eventId": "uuid" }`
- `400`: neplatný název stavu
- `404`: objednávka neexistuje
- `409`: nepovolený přechod stavového automatu (`{ "error": "…", "from": "pending", "to": "preparing", "allowed": ["accepted", "cancelled"] }`)

## 4. Přivolání obsluhy

### `GET /api/staff/waiter-calls`

Parametr `status`: `all` (výchozí) | `open` | `handled`.
Vrátí `{ "calls": [...] }` seřazené podle naléhavosti (nevyřízená nejdříve, `bill` před `service`, nejstarší nejdříve).

### `POST /api/staff/waiter-calls/:id/handle`

Označí přivolání jako vyřízené (nastaví `handled_at`).
- `200`: `{ "call": {…} }`
- `404`: přivolání neexistuje

## 5. Historie webhooků a ruční opakování

### `GET /api/staff/webhooks`

Parametry:
- `status`: `all` | `pending` | `delivered` | `failed`
- `limit`: `1–200` (výchozí `100`)

Vrátí `{ "webhooks": [...] }`. Každá položka obsahuje pole `attemptsHistory` se všemi jednotlivými pokusy (`attempt`, `responseStatus`, `responseBody`, `error`, `durationMs`, `attemptedAt`).

### `POST /api/staff/webhooks/:eventId/retry`

Zařadí selhaný (nebo čekající) webhook k okamžitému opakování se **stejným `eventId` a stejným tělem**.
- `200`: `{ "webhook": {…} }`
- `404`: webhook neexistuje
- `409`: webhook už byl úspěšně doručen

## 6. Statistiky

### `GET /api/staff/stats`

Vrátí souhrnné provozní statistiky:
```json
{
  "revenueToday": 124500,
  "deliveredTodayCount": 3,
  "revenueTotal": 124500,
  "deliveredTotalCount": 3,
  "countsByStatus": {
    "pending": 1,
    "accepted": 0,
    "preparing": 2,
    "ready": 0,
    "delivering": 0,
    "delivered": 3,
    "cancelled": 1
  },
  "topItems": [
    { "productId": 1, "name": "Pilsner Urquell 12°", "station": "bar", "quantity": 8, "revenue": 55200 }
  ],
  "avgDeliverySeconds": 480,
  "avgDeliveryMinutes": 8,
  "webhooks": { "pending": 0, "failed": 0, "delivered": 15, "totalAttempts": 16 },
  "openWaiterCalls": 1
}
```

## 7. Živé aktualizace (Server-Sent Events)

### `GET /api/staff/events`

Vyžaduje hlavičku `Authorization: Bearer <token>`. Server drží otevřený proud `text/event-stream`, každých 25 s posílá komentář `: ping` a při změnách odesílá události:

| Událost | Kdy nastane |
|---|---|
| `connected` | ihned po připojení klienta |
| `order.created` | dorazila nová objednávka z `POST /order` |
| `order.updated` | změnil se stav objednávky |
| `waiter_call.created` | dorazilo přivolání obsluhy |
| `waiter_call.handled` | přivolání bylo označeno jako vyřízené |
| `webhook.updated` | dokončil se pokus o doručení webhooku nebo bylo spuštěno ruční opakování |

## 8. Vývojářské endpointy (pro CLI `npm run status`)

- `GET /orders`
- `GET /waiter-calls`
- `PATCH /orders/:id/status` (respektuje stejný stavový automat a persistentní outbox jako `/api/staff/orders/:id/status`)

Ochrana: pokud je nastaven `DEV_API_TOKEN`, vyžadují hlavičku `X-Dev-Token`. V `NODE_ENV=production` bez `DEV_API_TOKEN` vracejí `404`.
