# PubSys Webhook – netriviální mechaniky

Přehled důležitých částí aplikace obsluhy, kde jsou v kódu a proč jsou navržené právě takto.

## 1. Stavový automat a atomický zápis (`src/status-machine.js`, `src/app.js`)

Objednávka nemůže skákat mezi stavy libovolně. Povolené přechody jsou pevně definované v `TRANSITIONS`:

```text
pending ──► accepted ──► preparing ──► ready ──► delivering ──► delivered
   │            │            │
   └────────────┴────────────┴──► cancelled
```

- `delivered` a `cancelled` jsou **konečné stavy** – nelze je dál měnit.
- Ze stavů `ready` a `delivering` už objednávku nelze zrušit (jídlo je hotové nebo na cestě ke stolu).
- Jakýkoli nepovolený přechod vrací HTTP `409 Conflict` s popisem chyby a seznamem povolených cílových stavů.
- Změna stavu objednávky, zvýšení `version = version + 1` i vložení odchozího webhooku do tabulky `webhook_outbox` probíhají **v jedné SQLite transakci (`BEGIN IMMEDIATE`)**. Nemůže tedy nastat stav, kdy se objednávka změnila, ale webhook se nezařadil (nebo kdy dvě současná kliknutí vytvoří stejnou verzi).

## 2. Persistentní fronta odchozích webhooků – outbox (`src/delivery.js`)

Když WebSocket server zrovna neběží nebo vypadne síť, změna stavu se neztratí:

1. Událost `order.status_changed` se uloží do `webhook_outbox` včetně hotového serializovaného JSON těla (`payload`) a pevného `event_id`.
2. Doručovač na pozadí pravidelně vybírá čekající události s `next_attempt_at <= teď` a odesílá je přes `fetch()` s timeoutem **5 s** (`AbortSignal.timeout`).
3. Při **každém opakování** se odešle **přesně stejné `eventId` a přesně stejné `payload`**, podepsané HMAC-SHA256. WebSocket server podle `eventId` bezpečně pozná případnou duplicitu.
4. Klasifikace odpovědi:
   - `2xx` → označeno jako `delivered`.
   - `400`, `401`, `403`, `404`, `422` (a ostatní `4xx` kromě `408`, `425`, `429`) → **trvalá chyba** (`failed`), **neopakuje se**.
   - `5xx`, `408`, `429`, timeout, síťová chyba → **dočasná chyba**, další pokus s exponenciálním backoffem `2 s · 2^(pokus−1)` (2 s, 4 s, 8 s, 16 s …), max. **5 minut** (`300 000 ms`), s náhodným rozptylem 0–20 %.
5. Protože je fronta uložená v SQLite, **přežije restart** serveru – po novém spuštění doručovač ihned pokračuje.
6. Každý jednotlivý pokus se zapisuje do tabulky `webhook_attempts` (číslo pokusu, HTTP kód, zkrácená odpověď, chyba, trvání v ms, čas). Selhanou událost může obsluha v rozhraní kdykoli **ručně zopakovat** (`POST /api/staff/webhooks/:eventId/retry`) – stále se stejným `eventId`.

## 3. Striktní pořadí verzí pro jednu objednávku (`src/delivery.js`)

Pokud obsluha rychle po sobě změní stav objednávky (např. `accepted` v2 a hned `preparing` v3), doručovač nesmí poslat v3 dřív, než je vyřešená v2 – jinak by WebSocket server starší v2 zahodil jako `stale`.

Proto SQL dotaz v `selectDueRows()` vybere pro každou objednávku **vždy jen nejnižší čekající verzi**:

```sql
AND NOT EXISTS (
    SELECT 1 FROM webhook_outbox prev
    WHERE prev.order_id = o.order_id
      AND prev.status = 'pending'
      AND prev.version < o.version
)
```

Jakmile se v2 doručí, smyčka doručovače ihned provede další průchod a bez zbytečného čekání odešle v3. Mezitím jiné objednávky nejsou čekáním této objednávky blokované.

## 4. Rozdělení bar / kuchyně, odhad přípravy a prioritizace (`src/kitchen.js`)

- Položky se dělí podle `productId` (kategorie `pivo`, `nealko`, `kava` mají ID 1–14 → **bar**, ostatní → **kuchyně**). Mapování je držené lokálně bez importu kódu z `websocket/`, jak vyžaduje společný kontrakt.
- **Odhad doby přípravy:** každá kategorie položek má základní čas (nápoje 2–3 min, studené k pivu 4 min, polévky 6 min, saláty/dezerty 9 min, hlavní jídla a burgery 15 min). Bar a kuchyně pracují souběžně, celkový odhad je maximum z obou stanic.
- **Zvýraznění dlouho čekajících objednávek:** pro aktivní stavy `accepted` (výchozí 5 min), `preparing` (odhad přípravy, min. 15 min) a `ready` (5 min) se hlídá čas v daném stavu. Překročení nastaví `isOverdue = true` a kartu na tabuli zvýrazní.
- **Řazení podle priority:** aktivní objednávky se řadí takto: (1) dlouho čekající (`isOverdue`), (2) objednávky stolů s nevyřízeným přivoláním (`bill` má přednost před `service`), (3) nejstarší přijaté nejdříve.

## 5. Autentizace obsluhy a živé aktualizace (`src/auth.js`, `src/events.js`)

- `STAFF_PIN` se porovnává v konstantním čase (`crypto.timingSafeEqual` nad SHA-256 otisky).
- Neúspěšné pokusy o přihlášení se počítají na IP adresu v klouzavém okně (výchozí 5 pokusů / 5 minut); překročení vrací `429`.
- Relace používá náhodný 256bitový token (`Authorization: Bearer`), v SQLite je uložený jen jeho SHA-256 otisk.
- Živé aktualizace do prohlížeče běží přes **Server-Sent Events (`GET /api/staff/events`)**. Klient čte proud přes `fetch()`, takže token jde vždy bezpečně v hlavičce `Authorization` a neobjeví se v URL ani v logu.

## 6. Bezpečná migrace existujících databází (`src/db.js`)

Při startu se kromě `CREATE TABLE IF NOT EXISTS` kontrolují sloupce přes `PRAGMA table_info` a chybějící sloupce (`orders.status_changed_at`, `orders.delivered_at`, `waiter_calls.handled_at`) se bezpečně doplní přes `ALTER TABLE`. Starší SQLite databáze tedy nastartují bez pádu a bez ztráty dat.
