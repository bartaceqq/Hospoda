# PubSys – netriviální mechaniky

Přehled, kde co najdete v kódu a proč to tak je.

## 1. Výpočet ceny na backendu (`src/orders.js` → `createOrder`)

Tablet posílá jen `productId`, `quantity` a `note`. Cokoli dalšího (cena, součet) server ignoruje.

- množství musí být celé číslo 1–20, max. 30 řádků a 60 kusů na objednávku, poznámka max. 140 znaků,
- produkt musí existovat a být `available` – vyprodaný → `409 product_unavailable` (tablet obnoví nabídku a položku z košíku odebere),
- `unitPrice` se vezme z databáze, `total = Σ quantity × unitPrice`,
- vše v **haléřích** (celá čísla) – žádné chyby zaokrouhlení typu `0.1 + 0.2`.

Ochrana proti dvojitému ťuknutí: tablet ke každému odeslání košíku vygeneruje `clientRequestId`.
Pokud stejný požadavek dorazí podruhé (např. po výpadku sítě), server vrátí už existující objednávku (`200`), novou nevytvoří.

## 2. Persistentní fronta pro partnera – outbox (`src/partner.js`)

Problém: objednávku uložíme a hned pošleme partnerovi. Co když partner neběží, nebo náš server spadne mezi uložením a odesláním?

Řešení:

1. Objednávka **i událost `order.created`** se uloží do SQLite **v jedné transakci** (tabulka `outbox`).
   Buď existuje obojí, nebo nic.
2. Odesílač každou sekundu vezme události s `status = 'pending'` a `next_attempt_at <= teď` a pošle je `fetch()`
   s timeoutem 5 s (`AbortSignal.timeout`).
3. Výsledek:
   - `2xx` nebo `409` → `sent`, objednávka `deliveryState = delivered`,
   - `400/401/403/404/422…` (trvalá chyba) → `failed`, **neopakuje se**, zákazník vidí „přivolejte obsluhu“,
   - `5xx`, `408`, `429`, timeout, síťová chyba → další pokus za `2 s · 2^(pokus−1)` (2, 4, 8, 16 s …), max. 5 min,
     +0–20 % náhody. Po 200 pokusech se to vzdá.
4. Při opakování se posílá **přesně stejné tělo** uložené v `outbox.payload` → stejné `eventId` i stejné `data.id`.
   Partner tak duplicitu pozná a nevytvoří dvě objednávky.
5. Fronta je v databázi, takže **přežije restart** serveru – po startu se pokračuje tam, kde se skončilo.
6. Jakmile health-check zjistí, že je partner zpět, čekající události se pošlou hned (nečeká se na konec backoffu).

Zákazníkovi tablet nikdy netvrdí, že obsluha objednávku přijala, dokud partner neodpověděl 202
(`status` zůstává `pending` „Čeká na potvrzení“ a `deliveryState` je `queued`/`retrying`).

## 3. Deduplikace událostí (`applyStatusEvent`)

Tabulka `processed_events(event_id PRIMARY KEY)`. Při příchodu webhooku:

1. Je `eventId` už v tabulce? → odpověď `200 duplicate`, nic se nemění, na tablet se nic neposílá.
2. Jinak se událost zpracuje a její `eventId` se zapíše **ve stejné transakci** jako změna objednávky.

Neznámá objednávka (`404`) se do tabulky nezapisuje – kdyby partner poslal webhook dřív, než my objednávku uložíme
(teoreticky), může to zkusit znovu.

## 4. Verzování stavu (`applyStatusEvent`)

Každá objednávka má `version`. Vytvořená = 1, partner při každé změně stavu zvýší o 1.

```
přijde verze 3 (preparing), máme 1  → použije se, máme 3
přijde verze 2 (accepted), máme 3   → "stale", ignoruje se (dorazila pozdě)
přijde verze 3 znovu s jiným eventId → "stale", ignoruje se
```

Webhooky se po síti můžou předbíhat (dva rychlé kliky obsluhy, opakované doručení). Bez verzí by pozdě
doručené „Přijato“ přepsalo novější „Připravuje se“. Totéž kontroluje i klient na tabletu.

Každá použitá změna se zapíše do `order_status_history` (stav, verze, eventId, čas).

## 5. Izolace stolů (`src/ws.js`, `src/tables.js`)

- Tablet se prokazuje náhodným tokenem, server ukládá jen jeho SHA-256 otisk.
- Stůl se zjišťuje **z tokenu**, nikdy z čísla, které pošle klient – změna URL nic nezmění.
- HTTP API (`Authorization: Bearer`) i WebSocket (`session.authenticate`) používají stejný token.
- WebSocket spojení jsou v `Map<tableId, Set<WebSocket>>`, zprávy o objednávkách jdou jen do množiny daného stolu.
- Zákazník vidí jen objednávky **aktuální návštěvy** (`visits`). Po zaplacení obsluha návštěvu uzavře
  (`POST /api/admin/tables/:id/close-visit`) a další hosté u stolu už předchozí útratu nevidí.

## 6. Podepisování (`src/signature.js`)

HMAC-SHA256 nad surovým tělem, hlavička `X-Webhook-Signature: sha256=<hex>`, porovnání `crypto.timingSafeEqual`.
Klíč z `WEBHOOK_SECRET`. Podrobně v `docs/contract.md`.

## Testy

`npm test` (Node.js test runner) ověřuje všechny výše uvedené body: výpočet ceny a ignorování klientské ceny,
validace, vyprodaný produkt, idempotenci `clientRequestId`, podpis, deduplikaci, zastaralé verze, izolaci stolů
přes WebSocket, snapshot po znovupřipojení, opakování se stejným `eventId` (falešný partner vrací 503, 503, 202)
a to, že trvalá chyba 400 se neopakuje.
