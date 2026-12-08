# PubSys – Webhook (aplikace obsluhy) – INTEGRAČNÍ PROTOTYP

> **Tato složka (`webhook/`) patří skupině Webhook (obsluha).** Druhá skupina pracuje ve složce [`../websocket/`](../websocket/).

> **Pozor:** toto je pouze **základní kostra** připravená WebSocket skupinou, aby šlo vyvíjet a testovat
> zákaznickou aplikaci bez čekání. Zbytek aplikace (rozhraní obsluhy, stavový automat, opakované doručování…)
> si **partnerská (Webhook) skupina implementuje sama** – viz `TODO.md`.

Části označené v kódu jako *PROTOTYP* nebo *TODO* jsou jen pro integrační testování.

## Co kostra umí

| Endpoint | Ochrana | Popis |
|---|---|---|
| `POST /order` | HMAC podpis | přijme `order.created`, ověří data, uloží do SQLite, odpoví `202 Accepted`; duplicitu pozná podle `data.id` / `eventId` |
| `POST /waiter-call` | HMAC podpis | přijme přivolání obsluhy (`waiter.called`), uloží, `202` |
| `GET /health` | – | `{ ok: true }` |
| `GET /orders` | *testovací* | výpis objednávek s položkami |
| `GET /waiter-calls` | *testovací* | výpis přivolání |
| `PATCH /orders/:id/status` | *testovací* | `{ "status": "preparing" }` → zvýší `version`, uloží, **odešle podepsaný webhook** na `callbackUrl` |

**Testovací endpointy** (`GET /orders`, `GET /waiter-calls`, `PATCH /orders/:id/status`):
- je-li nastaven `DEV_API_TOKEN`, vyžadují hlavičku `X-Dev-Token`,
- v `NODE_ENV=production` bez `DEV_API_TOKEN` jsou úplně vypnuté (`404`).

`callbackUrl` z objednávky se přijme jen tehdy, je-li v `ALLOWED_CALLBACK_URLS` – server tedy neposílá webhooky
na libovolnou adresu, kterou by mu někdo podstrčil.

## Spuštění

```bash
npm install
npm run setup -- nase-tajne-heslo   # stejné heslo jako skupina WebSocket
npm start                           # port 3000, v síti se ohlásí sám
```

Změna stavu z příkazové řádky:

```bash
npm run status                          # výpis objednávek
npm run status -- <orderId> accepted
npm run status -- last delivering       # poslední objednávka
```

nebo přes curl:

```bash
curl -X PATCH http://localhost:3000/orders/<id>/status -H 'Content-Type: application/json' -d '{"status":"ready"}'
```

## Testy

```bash
npm test
```

## Kontrakt

Formát zpráv, podpis, stavy a kódy odpovědí jsou v `docs/contract.md` (stejný soubor jako u WebSocket aplikace).
Při změně kontraktu je potřeba se domluvit s druhou skupinou a upravit oba soubory.

## Struktura

```text
webhook/
├── server.js
├── src/
│   ├── app.js             endpointy (PROTOTYP)
│   ├── config.js
│   ├── db.js              SQLite schéma
│   ├── signature.js       HMAC-SHA256 (stejný formát jako druhá strana)
│   ├── validate.js        základní validace událostí
│   └── webhook-sender.js  odeslání order.status_changed (jeden pokus – TODO opakování)
├── scripts/set-status.js  CLI pro změnu stavu
├── test/
├── docs/contract.md
└── TODO.md
```
