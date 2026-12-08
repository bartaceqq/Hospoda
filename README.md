# Pub System – digitální objednávkový systém pro hospodu

## Čí je která složka

| Složka | Skupina | Co to je | Port | Stav |
|---|---|---|---|---|
| [`websocket/`](websocket/) | **WebSocket** | tablety u stolů | 3001 | hotovo v rozsahu zadání |
| [`webhook/`](webhook/) | **Webhook** | aplikace obsluhy | 3000 | jen kostra, dokončuje tato skupina ([TODO](webhook/TODO.md)) |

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

Zkouška: na tabletu objednejte a na počítači Webhook skupiny spusťte `npm run status -- last delivering`.

## Když se nenajdou

1. **Heslo** musí být na obou stranách stejné.
2. **Firewall**: povolte Node.js přístup k síti (Windows se zeptá při prvním startu – i pro „veřejné sítě“).
   Na Linuxu povolte TCP 3000 / 3001 a UDP 41234.
3. **Školní Wi-Fi** často zařízení od sebe odděluje. Zkuste hotspot z telefonu.
4. **Ruční IP** (když síť jen blokuje broadcast): do `websocket/.env` napište `PARTNER_URL=http://<IP počítače Webhook>:3000`.
