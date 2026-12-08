# TODO – partnerská (Webhook) skupina

Kostra pokrývá jen integrační minimum. Tohle je na vás:

## Povinné podle zadání

- [ ] **Grafické rozhraní pro obsluhu** – přehled objednávek po stolech, detail, tlačítka pro změnu stavu.
- [ ] **Kompletní správa objednávek** – filtrování, vyhledávání, detail s poznámkami k položkám.
- [ ] **Stavový automat** – povolené přechody (např. `pending → accepted → preparing → ready → delivering → delivered`,
      `cancelled` jen z některých stavů). Teď `PATCH /orders/:id/status` povolí cokoli.
- [ ] **Řazení a prioritizace** – nejstarší nejdřív, zvýraznění dlouho čekajících, oddělení nápojů a jídel (bar / kuchyně)…
- [ ] **Opakované doručování webhooků** – persistentní fronta, backoff, **stejné `eventId` při opakování**,
      trvalé chyby (`400`, `401`, `404`) neopakovat. Inspirace: `websocket/src/partner.js`.
- [ ] **Historie doručování** – tabulka `webhook_log` už existuje, chybí pokusy, zobrazení a ruční opakování.
- [ ] **Pořadí událostí** – pokud budete posílat webhooky paralelně, `version` musí odpovídat pořadí změn
      (WebSocket server starší verze zahodí).
- [ ] **Přivolání obsluhy** – zobrazení v rozhraní, potvrzení vyřízení.
- [ ] **Statistiky** – tržby, nejprodávanější položky, průměrná doba přípravy…
- [ ] Vlastní business logika.

## Doporučené

- [ ] Ochrana rozhraní obsluhy (přihlášení personálu).
- [ ] Živé aktualizace rozhraní obsluhy (např. vlastní WebSocket nebo Server-Sent Events).
- [ ] Uzavření návštěvy stolu po zaplacení – WebSocket server má `POST /api/admin/tables/:id/close-visit`
      (hlavička `X-Admin-Token`); případně domluvit novou událost v kontraktu.
- [ ] Rozšířit testy (`node --test`).
- [ ] Odstranit nebo zabezpečit testovací endpointy před nasazením.
