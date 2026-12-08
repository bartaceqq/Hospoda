// Ukázkový jídelní lístek české hospody. Ceny jsou v haléřích (24900 = 249 Kč).
// Alergeny podle číslování EU (1 lepek, 3 vejce, 7 mléko, 9 celer, 10 hořčice …).

const categories = [
    { slug: 'pivo', name: 'Pivo', icon: 'beer' },
    { slug: 'nealko', name: 'Nealko', icon: 'glass' },
    { slug: 'kava', name: 'Káva a čaj', icon: 'cup' },
    { slug: 'k-pivu', name: 'K pivu', icon: 'snack' },
    { slug: 'polevky', name: 'Polévky', icon: 'bowl' },
    { slug: 'hlavni', name: 'Hlavní jídla', icon: 'plate' },
    { slug: 'burgery', name: 'Burgery', icon: 'burger' },
    { slug: 'salaty', name: 'Saláty', icon: 'leaf' },
    { slug: 'dezerty', name: 'Dezerty', icon: 'cake' },
];

const products = [
    ['pivo', 'Pilsner Urquell 12°', 'Tankové, čepované na hladinku.', '0,5 l', 6900, 'beer-light', '1'],
    ['pivo', 'Pilsner Urquell 12° – malé', 'Tankové, čepované na hladinku.', '0,3 l', 4900, 'beer-light', '1'],
    ['pivo', 'Kozel Černý 10°', 'Tmavý ležák s karamelovou chutí.', '0,5 l', 5900, 'beer-dark', '1'],
    ['pivo', 'Řezané pivo', 'Půl na půl světlé a tmavé, vrstvené.', '0,5 l', 6500, 'beer-cut', '1'],
    ['pivo', 'Svijanský Máz 11°', 'Nefiltrovaný ležák z Pivovaru Svijany.', '0,5 l', 5900, 'beer-light', '1'],
    ['pivo', 'Birell Polotmavý', 'Nealkoholické pivo.', '0,5 l', 4900, 'beer-dark', '1'],
    ['nealko', 'Domácí limonáda', 'Bezinka a máta, nebo citron se zázvorem – dle nabídky dne.', '0,4 l', 6900, 'lemonade', ''],
    ['nealko', 'Kofola čepovaná', 'Klasika z výčepu.', '0,5 l', 5500, 'cola', ''],
    ['nealko', 'Rajec neperlivý', 'Pramenitá voda.', '0,33 l', 3900, 'water', ''],
    ['nealko', 'Mattoni perlivá', 'Minerální voda.', '0,33 l', 3900, 'water', ''],
    ['nealko', 'Jablečný mošt', 'Lisovaný, nefiltrovaný, z Vysočiny.', '0,3 l', 5200, 'juice', ''],
    ['kava', 'Espresso', 'Výběrová káva z pražírny v Holešovicích.', '7 g', 5200, 'coffee', ''],
    ['kava', 'Cappuccino', 'Espresso s napěněným mlékem.', '150 ml', 6900, 'coffee', '7'],
    ['kava', 'Čaj z čerstvé máty', 'S medem a citronem.', '0,3 l', 5900, 'tea', ''],
    ['k-pivu', 'Nakládaný hermelín', 'S cibulí, česnekem a feferonkou, pečivo.', '150 g', 13900, 'hermelin', '1,7'],
    ['k-pivu', 'Utopenci', 'Domácí nakládané špekáčky s cibulí, chléb.', '2 ks', 11900, 'utopenci', '1,10'],
    ['k-pivu', 'Smažené cibulové kroužky', 'S tatarskou omáčkou.', '150 g', 9900, 'fries', '1,3,7'],
    ['k-pivu', 'Topinky s česnekem', 'Smažený chléb, česnek, sůl.', '3 ks', 7900, 'toast', '1'],
    ['polevky', 'Česnečka', 'Se sýrem, šunkou a krutony.', '0,33 l', 7900, 'soup-light', '1,7'],
    ['polevky', 'Gulášová polévka', 'Hovězí, s bramborem, chléb.', '0,33 l', 8900, 'soup-goulash', '1,9'],
    ['polevky', 'Kulajda', 'Smetanová s houbami, koprem a zastřeným vejcem.', '0,33 l', 9500, 'soup-light', '3,7,9'],
    ['hlavni', 'Svíčková na smetaně', 'Hovězí svíčková, houskový knedlík, brusinky, šlehačka.', '150 g', 26900, 'svickova', '1,3,7,9,10'],
    ['hlavni', 'Vepřo knedlo zelo', 'Pečená krkovice, bramborový knedlík, dušené zelí.', '200 g', 23900, 'pork', '1,3'],
    ['hlavni', 'Smažený řízek', 'Vepřový, bramborový salát s majonézou.', '180 g', 24900, 'schnitzel', '1,3,7,10'],
    ['hlavni', 'Hovězí guláš', 'Šestero knedlíku, cibule.', '200 g', 24500, 'goulash', '1,3,9'],
    ['hlavni', 'Smažený sýr', 'Eidam, hranolky, tatarská omáčka.', '120 g', 19900, 'cheese', '1,3,7'],
    ['hlavni', 'Pečená kachna', 'Čtvrtka kachny, červené zelí, lokše.', '1/4', 32900, 'duck', '1,3,7'],
    ['burgery', 'Hovězí burger', 'Hovězí 180 g, čedar, slanina, cibulové chutney, hranolky.', '180 g', 24900, 'burger', '1,3,7,10'],
    ['burgery', 'Trhané vepřové', 'Pomalu pečené vepřové, BBQ, coleslaw, hranolky.', '150 g', 22900, 'burger', '1,3,7,10'],
    ['burgery', 'Vege burger', 'Grilovaný halloumi, pečená paprika, rukola, hranolky.', '120 g', 21900, 'burger-vege', '1,7'],
    ['salaty', 'Salát s kozím sýrem', 'Listy, řepa, vlašské ořechy, medový dresink.', '300 g', 19900, 'salad', '7,8'],
    ['salaty', 'Caesar s kuřecím', 'Římský salát, kuřecí prsa, parmazán, krutony.', '300 g', 21900, 'salad', '1,3,4,7'],
    ['dezerty', 'Jablečný štrúdl', 'Se šlehačkou a vanilkovou zmrzlinou.', '1 ks', 10900, 'strudel', '1,3,7,8'],
    ['dezerty', 'Palačinky s tvarohem', 'Tvaroh, borůvky, zakysaná smetana.', '2 ks', 11900, 'pancakes', '1,3,7'],
    ['dezerty', 'Medovník', 'Domácí, podle receptu z Ořechova.', '1 ks', 9900, 'cake', '1,3,7,8'],
];

// Pro ukázku: jedna položka je vyprodaná
const unavailable = new Set(['Pečená kachna']);

module.exports = { categories, products, unavailable };
