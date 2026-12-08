# Možná budoucí rozšíření

Základní požadavky aplikace obsluhy jsou hotové. Níže jsou náměty na další vylepšení do budoucna:

- [ ] **Uzavření návštěvy stolu po zaplacení** – propojit vyřízení přivolání „Chceme platit“ s voláním `POST /api/admin/tables/:id/close-visit` na WebSocket serveru (nebo domluvit novou událost v kontraktu).
- [ ] **Zvukové upozornění** – volitelný krátký tón při nové objednávce nebo naléhavém přivolání obsluhy (s přepínačem ztlumení v horní liště).
- [ ] **Tisk kuchyňských a barových lístků** – podpora ESC/POS termotiskárny nebo čistý tiskový styl (`@media print`).
- [ ] **Více účtů a rolí personálu** – samostatné přihlášení pro barmana, kuchaře a číšníka s logováním, kdo stav změnil.
- [ ] **Export statistik** – stažení denního přehledu tržeb a prodaných položek do CSV.
- [ ] **Částečné vyřízení stanice** – odškrtávání jednotlivých položek nebo oddělené potvrzení baru a kuchyně v rámci jedné smíšené objednávky.
