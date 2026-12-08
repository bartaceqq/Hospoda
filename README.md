# Pub System – digitální objednávkový systém pro hospodu

## Účel

Host objedná na tabletu u stolu, objednávka se přes HTTP předá aplikaci obsluhy a každá změna stavu se
webhookem vrátí zpět a přes WebSocket se hned ukáže na tabletu daného stolu.

## Dokumentace rozhraní

- [Kontrakt mezi aplikacemi](websocket/docs/contract.md) – endpointy, payloady, HMAC podpis, nedostupnost druhé strany
- [WebSocket zprávy](websocket/docs/websocket.md) – typy zpráv, autorizace, heartbeat, znovupřipojení
- [Netriviální mechaniky tabletů](websocket/docs/mechanics.md) – fronta s opakováním, deduplikace, verzování, výpočet ceny
- [API obsluhy](webhook/docs/api.md) a [mechaniky obsluhy](webhook/docs/mechanics.md) – stavový automat, doručování webhooků

## Čí je která složka

| Složka | Skupina | Co to je | Port | Stav |
|---|---|---|---|---|
| [`websocket/`](websocket/) | **WebSocket** | tablety u stolů | 3001 | hotovo v rozsahu zadání |
| [`webhook/`](webhook/) | **Webhook** | aplikace obsluhy | 3000 | hotovo ([návod](webhook/README.md)) |

Každá skupina upravuje jen svou složku. Společný je pouze kontrakt `docs/contract.md` – je v obou složkách,
změny si domluvte a upravte obě kopie.

## Spuštění na dvou počítačích

Potřeba: Node.js 22.13+, oba počítače ve **stejné síti**. IP adresy se nenastavují – servery se najdou samy.
Domluvte si jedno heslo (aspoň 8 znaků), do gitu se neukládá.

```bash
git clone https://github.com/bartaceqq/Hospoda
cd Hospoda
```

Skupina **Webhook**:

```bash
cd webhook
npm install
npm run setup -- nase-tajne-heslo
npm start
```

Skupina **WebSocket**:

```bash
cd websocket
npm install
npm run setup -- nase-tajne-heslo
npm run tables      # odkazy pro tablety
npm start           # do pár sekund vypíše „partner nalezen na http://…“
```

Zkouška: na tabletu objednejte, na počítači Webhook skupiny otevřete `http://localhost:3000`, přihlaste se PINem
obsluhy (`STAFF_PIN` v `webhook/.env`) a posouvejte stav objednávky.

## Když se nenajdou

1. **Heslo** musí být na obou stranách stejné.
2. **Firewall**: povolte Node.js přístup k síti (Windows se zeptá při prvním startu – i pro „veřejné sítě“).
   Na Linuxu povolte TCP 3000 / 3001 a UDP 41234.
3. **Školní Wi-Fi** často zařízení od sebe odděluje. Zkuste hotspot z telefonu.
4. **Ruční IP** (když síť jen blokuje broadcast): do `websocket/.env` napište `PARTNER_URL=http://<IP počítače Webhook>:3000`.
