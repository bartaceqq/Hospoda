// Vygeneruje vlastní ilustrace produktů (SVG) do public/img/products.
// Jsou to naše vlastní kresby – žádné cizí fotografie, žádné licenční problémy.
// Spuštění: node scripts/generate-illustrations.js
const fs = require('node:fs');
const path = require('node:path');

const OUT = path.join(__dirname, '..', 'public', 'img', 'products');
const C = {
    bg: '#2b2925', table: '#35312b', plate: '#e9e2d3', plateShade: '#cfc6b3',
    glass: 'rgba(233,226,211,0.18)', glassEdge: 'rgba(233,226,211,0.45)', foam: '#f3ecdc',
    knedlik: '#efe6cf', knedlikDot: '#d9cba7', sauce: '#c99a4b', beef: '#7a4a33', brownDark: '#5a3424',
    golden: '#d39a41', goldenDark: '#a8702a', green: '#7b8a4a', greenDark: '#56653a', red: '#a63d2f', cream: '#f2ead8',
};

const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" role="img">
<rect width="400" height="300" fill="${C.bg}"/>
<ellipse cx="200" cy="262" rx="170" ry="22" fill="${C.table}"/>
${body}
</svg>\n`;

// ---------- Primitiva ----------
const plate = (extra = '') => `
<ellipse cx="200" cy="178" rx="160" ry="92" fill="${C.plateShade}"/>
<ellipse cx="200" cy="172" rx="160" ry="92" fill="${C.plate}"/>
<ellipse cx="200" cy="172" rx="118" ry="66" fill="none" stroke="${C.plateShade}" stroke-width="2"/>
${extra}`;

const knedliky = (positions, color = C.knedlik, dot = C.knedlikDot) => positions.map(([x, y]) => `
<ellipse cx="${x}" cy="${y + 5}" rx="30" ry="20" fill="${dot}"/>
<ellipse cx="${x}" cy="${y}" rx="30" ry="20" fill="${color}"/>
<circle cx="${x - 10}" cy="${y - 4}" r="2" fill="${dot}"/><circle cx="${x + 8}" cy="${y + 3}" r="2" fill="${dot}"/><circle cx="${x + 2}" cy="${y - 8}" r="1.6" fill="${dot}"/>`).join('');

function pint(liquid, { foam = true, layered = null, bubbles = true } = {}) {
    const glassPath = 'M140 52 L260 52 L248 250 Q200 258 152 250 Z';
    let fill = `<path d="M143 86 L257 86 L248 246 Q200 254 152 246 Z" fill="${liquid}"/>`;
    if (layered) fill = `<path d="M143 86 L257 86 L251 170 L149 170 Z" fill="${layered[0]}"/><path d="M149 170 L251 170 L248 246 Q200 254 152 246 Z" fill="${layered[1]}"/>`;
    const bub = bubbles ? [[170, 200], [215, 150], [230, 210], [185, 130], [200, 228]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="2.2" fill="rgba(255,255,255,0.35)"/>`).join('') : '';
    const head = foam ? `<path d="M141 60 Q160 48 180 58 Q200 46 220 58 Q240 48 259 60 L257 88 L143 88 Z" fill="${C.foam}"/>` : '';
    return `${fill}${bub}${head}
<path d="${glassPath}" fill="${C.glass}" stroke="${C.glassEdge}" stroke-width="3"/>
<path d="M158 70 L166 236" stroke="rgba(255,255,255,0.25)" stroke-width="6" stroke-linecap="round"/>
<path d="M258 110 Q292 112 292 150 Q292 190 254 196" fill="none" stroke="${C.glassEdge}" stroke-width="10"/>`;
}

function tumbler(liquid, extra = '') {
    return `<path d="M150 80 L250 80 L242 248 Q200 256 158 248 Z" fill="${liquid}"/>
${extra}
<path d="M146 60 L254 60 L243 250 Q200 258 157 250 Z" fill="${C.glass}" stroke="${C.glassEdge}" stroke-width="3"/>
<path d="M162 74 L168 236" stroke="rgba(255,255,255,0.22)" stroke-width="5" stroke-linecap="round"/>`;
}

function bowl(soup, extra = '') {
    return `<path d="M80 150 Q90 250 200 252 Q310 250 320 150 Z" fill="${C.plateShade}"/>
<path d="M80 150 Q92 238 200 240 Q308 238 320 150 Z" fill="${C.plate}"/>
<ellipse cx="200" cy="150" rx="120" ry="40" fill="${C.plateShade}"/>
<ellipse cx="200" cy="152" rx="108" ry="33" fill="${soup}"/>
${extra}`;
}

function bun(top, extraLayers) {
    return `<ellipse cx="200" cy="236" rx="118" ry="16" fill="#9c6a33"/>
<path d="M88 214 Q200 236 312 214 L312 228 Q200 252 88 228 Z" fill="${C.golden}"/>
${extraLayers}
<path d="M84 140 Q90 64 200 62 Q310 64 316 140 Q200 156 84 140 Z" fill="${top}"/>
${[[150, 96], [190, 84], [232, 92], [262, 112], [170, 118], [214, 112]].map(([x, y]) => `<ellipse cx="${x}" cy="${y}" rx="5" ry="2.5" fill="#f1dfb0"/>`).join('')}`;
}

// ---------- Produkty ----------
const art = {
    'beer-light': svg(pint('#d9a233')),
    'beer-dark': svg(pint('#3d2116')),
    'beer-cut': svg(pint('', { layered: ['#3d2116', '#d9a233'] })),
    cola: svg(tumbler('#3a1f14', `<path d="M150 80 L250 80 L249 92 L151 92 Z" fill="#b98a62"/>
<rect x="196" y="40" width="9" height="140" rx="3" fill="#a3552d" transform="rotate(10 200 110)"/>`)),
    lemonade: svg(tumbler('#e3cf7c', `<circle cx="226" cy="110" r="26" fill="#f2df8c" stroke="#d6b84a" stroke-width="5"/>
<path d="M226 88 L226 132 M204 110 L248 110" stroke="#d6b84a" stroke-width="2"/>
<ellipse cx="176" cy="150" rx="16" ry="8" fill="${C.green}" transform="rotate(-30 176 150)"/>
<ellipse cx="196" cy="196" rx="15" ry="7" fill="${C.greenDark}" transform="rotate(25 196 196)"/>
<rect x="180" y="130" width="30" height="26" rx="4" fill="rgba(255,255,255,0.25)"/>`)),
    water: svg(tumbler('rgba(190,210,205,0.35)', [[180, 200], [200, 170], [220, 214], [190, 130], [228, 150], [210, 236]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="3" fill="rgba(255,255,255,0.45)"/>`).join(''))),
    juice: svg(tumbler('#b8752a', `<path d="M150 80 L250 80 L249 88 L151 88 Z" fill="#d9a05a"/>`)),
    coffee: svg(`<ellipse cx="200" cy="232" rx="130" ry="26" fill="${C.plateShade}"/><ellipse cx="200" cy="226" rx="130" ry="26" fill="${C.plate}"/>
<path d="M120 120 L280 120 Q276 222 200 226 Q124 222 120 120 Z" fill="${C.plate}"/>
<path d="M280 140 Q324 140 320 172 Q316 200 270 196" fill="none" stroke="${C.plate}" stroke-width="12"/>
<ellipse cx="200" cy="120" rx="80" ry="20" fill="${C.plateShade}"/>
<ellipse cx="200" cy="122" rx="72" ry="16" fill="#8a5a36"/>
<path d="M176 122 Q200 106 224 122 Q200 136 176 122 Z" fill="#c9a079"/>`),
    tea: svg(tumbler('rgba(170,150,70,0.55)', `<ellipse cx="190" cy="150" rx="22" ry="10" fill="${C.green}" transform="rotate(-25 190 150)"/>
<ellipse cx="214" cy="186" rx="20" ry="9" fill="${C.greenDark}" transform="rotate(30 214 186)"/>
<ellipse cx="200" cy="214" rx="18" ry="8" fill="${C.green}" transform="rotate(-10 200 214)"/>
<circle cx="230" cy="110" r="20" fill="#f2df8c" stroke="#d6b84a" stroke-width="4"/>`)),
    'soup-light': svg(bowl('#e2cf9b', `<rect x="160" y="140" width="16" height="14" rx="3" fill="${C.golden}"/><rect x="214" y="148" width="15" height="13" rx="3" fill="${C.golden}"/><rect x="190" y="132" width="13" height="12" rx="3" fill="${C.goldenDark}"/>
${[[150, 156], [232, 140], [178, 162], [250, 158]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="3" fill="${C.green}"/>`).join('')}`)),
    'soup-goulash': svg(bowl('#8e3b22', `<rect x="160" y="140" width="18" height="16" rx="4" fill="#5a2416"/><rect x="214" y="146" width="18" height="14" rx="4" fill="#e1c48a"/><rect x="190" y="132" width="15" height="13" rx="4" fill="#5a2416"/><rect x="236" y="134" width="14" height="12" rx="4" fill="#e1c48a"/>`)),
    svickova: svg(plate(`<ellipse cx="236" cy="168" rx="80" ry="48" fill="${C.sauce}"/>
<path d="M200 150 q40 -14 80 0 l-4 28 q-36 10 -72 0 z" fill="${C.beef}"/>
<path d="M210 176 q36 -10 72 2 l-6 22 q-32 8 -62 -2 z" fill="#8a573c"/>
${knedliky([[128, 150], [118, 192], [164, 208]])}
<circle cx="262" cy="134" r="12" fill="${C.cream}"/><circle cx="270" cy="128" r="9" fill="#fff8ea"/>
<ellipse cx="292" cy="154" rx="14" ry="9" fill="${C.red}"/><circle cx="288" cy="152" r="3" fill="#c8594a"/>`)),
    pork: svg(plate(`<path d="M196 130 q46 -16 92 4 l-6 40 q-44 10 -82 -2 z" fill="#9c6239"/><path d="M196 130 q46 -16 92 4 l-2 10 q-44 -14 -88 0 z" fill="#c38a52"/>
${knedliky([[122, 156], [150, 202]], '#e7e2d6', '#c9c1ae')}
${[0, 1, 2, 3, 4, 5].map((i) => `<path d="M${210 + i * 12} 200 q10 -10 20 0" fill="none" stroke="#d8d07a" stroke-width="5" stroke-linecap="round"/>`).join('')}`)),
    schnitzel: svg(plate(`<path d="M150 120 q60 -30 130 0 q30 30 0 70 q-60 30 -130 0 q-30 -40 0 -70z" fill="${C.golden}"/>
${[[180, 140], [220, 130], [250, 160], [200, 170], [170, 172], [240, 186]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="5" fill="${C.goldenDark}"/>`).join('')}
<path d="M280 190 l30 -10 l-8 28 z" fill="#efd46a"/>
<ellipse cx="128" cy="202" rx="42" ry="22" fill="#efe3bb"/>${[[114, 198], [132, 206], [142, 194], [120, 210]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="3" fill="#b89f5a"/>`).join('')}<circle cx="126" cy="190" r="3" fill="${C.green}"/>`)),
    goulash: svg(plate(`<ellipse cx="228" cy="164" rx="82" ry="50" fill="#7e2f1b"/>
${[[200, 150], [240, 140], [260, 170], [220, 182], [190, 176]].map(([x, y]) => `<rect x="${x}" y="${y}" width="22" height="18" rx="5" fill="#4e1c11"/>`).join('')}
<circle cx="248" cy="156" r="10" fill="none" stroke="#efe4c8" stroke-width="4"/><circle cx="214" cy="168" r="8" fill="none" stroke="#efe4c8" stroke-width="4"/>
${knedliky([[118, 150], [112, 192], [154, 212]])}`)),
    cheese: svg(plate(`<rect x="160" y="124" width="108" height="64" rx="12" fill="${C.golden}"/><rect x="160" y="124" width="108" height="14" rx="8" fill="#e5b45c"/>
${[0, 1, 2, 3, 4, 5, 6].map((i) => `<rect x="${100 + i * 9}" y="${170 + (i % 3) * 6}" width="8" height="46" rx="3" fill="#e6bd5f" transform="rotate(${-20 + i * 6} ${104 + i * 9} 190)"/>`).join('')}
<ellipse cx="290" cy="196" rx="28" ry="16" fill="${C.plateShade}"/><ellipse cx="290" cy="192" rx="24" ry="12" fill="#f0ead2"/>`)),
    duck: svg(plate(`<path d="M190 120 q70 -20 96 30 q10 40 -40 48 q-60 8 -70 -30 q-6 -30 14 -48z" fill="#8b4a26"/><path d="M200 130 q50 -14 74 16" fill="none" stroke="#b46b3a" stroke-width="8" stroke-linecap="round"/>
<ellipse cx="128" cy="160" rx="44" ry="26" fill="#6c2b4a"/>${[0, 1, 2, 3].map((i) => `<path d="M${100 + i * 16} 152 q8 10 18 0" fill="none" stroke="#8f3d63" stroke-width="4"/>`).join('')}
<ellipse cx="170" cy="210" rx="44" ry="18" fill="#e9dbb4"/><circle cx="160" cy="206" r="4" fill="#c9a96a"/><circle cx="184" cy="214" r="3" fill="#c9a96a"/>`)),
    burger: svg(bun('#c48a3e', `<path d="M86 196 Q200 214 314 196 L314 210 Q200 230 86 210 Z" fill="${C.brownDark}"/>
<path d="M90 176 Q200 200 310 176 L314 198 Q200 218 86 198 Z" fill="#6b3a22"/>
<path d="M82 164 q30 22 60 6 q30 20 60 2 q30 20 60 2 q30 18 56 -6 l2 16 q-116 26 -240 0z" fill="#e2a83a"/>
<path d="M84 150 q36 16 72 4 q30 14 64 2 q36 14 96 -4 l0 12 q-116 22 -232 0z" fill="${C.green}"/>`)),
    'burger-vege': svg(bun('#b88446', `<path d="M86 196 Q200 214 314 196 L314 210 Q200 230 86 210 Z" fill="#c55a32"/>
<path d="M90 176 Q200 200 310 176 L314 198 Q200 218 86 198 Z" fill="#efe1bb"/><path d="M110 186 l20 6 M170 194 l20 4 M240 192 l24 -4" stroke="#b89060" stroke-width="5" stroke-linecap="round"/>
<path d="M84 150 q36 16 72 4 q30 14 64 2 q36 14 96 -4 l0 22 q-116 22 -232 0z" fill="${C.greenDark}"/>`)),
    salad: svg(bowl('#59683a', `${[[150, 146, -20], [190, 138, 10], [230, 146, -10], [250, 160, 25], [170, 162, 30], [212, 158, -30]].map(([x, y, r]) => `<ellipse cx="${x}" cy="${y}" rx="24" ry="11" fill="${C.green}" transform="rotate(${r} ${x} ${y})"/>`).join('')}
<circle cx="182" cy="150" r="10" fill="${C.cream}"/><circle cx="236" cy="152" r="9" fill="${C.cream}"/>
<rect x="206" y="138" width="14" height="12" rx="3" fill="#7a2338"/><rect x="156" y="160" width="12" height="11" rx="3" fill="#7a2338"/>
<ellipse cx="258" cy="142" rx="8" ry="6" fill="#a7743f"/>`)),
    hermelin: svg(plate(`<path d="M150 116 q60 -26 112 0 l0 52 q-56 22 -112 0 z" fill="#eee6d2"/><ellipse cx="206" cy="116" rx="56" ry="18" fill="#f7f1e2"/>
<path d="M170 150 q40 10 76 0" fill="none" stroke="#d9cdb0" stroke-width="3"/>
<path d="M258 150 q30 -6 40 20 q-20 10 -40 -6z" fill="${C.red}"/>
${[[130, 196], [164, 206], [198, 212]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="14" fill="none" stroke="#d9c6e0" stroke-width="5"/>`).join('')}
<path d="M240 186 q30 -16 64 0 l-6 30 q-26 10 -54 0z" fill="#8a5d32"/><path d="M244 190 q26 -12 56 0" fill="none" stroke="#c49a62" stroke-width="5"/>`)),
    utopenci: svg(`<rect x="120" y="70" width="160" height="180" rx="22" fill="rgba(222,214,170,0.35)"/>
<rect x="132" y="96" width="136" height="148" rx="14" fill="rgba(206,182,110,0.45)"/>
<rect x="146" y="110" width="44" height="110" rx="22" fill="#b8573c" transform="rotate(-8 168 165)"/><rect x="206" y="118" width="44" height="106" rx="22" fill="#a24a33" transform="rotate(10 228 171)"/>
${[[170, 140], [226, 156], [196, 196], [160, 210]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="13" fill="none" stroke="#eadff0" stroke-width="5"/>`).join('')}
<rect x="114" y="56" width="172" height="26" rx="8" fill="#6a6450"/>
<rect x="120" y="70" width="160" height="180" rx="22" fill="none" stroke="${C.glassEdge}" stroke-width="3"/>`),
    fries: svg(plate([[150, 150], [196, 140], [242, 150], [170, 192], [220, 190]].map(([x, y]) => `<ellipse cx="${x}" cy="${y}" rx="30" ry="20" fill="none" stroke="${C.golden}" stroke-width="12"/><ellipse cx="${x}" cy="${y}" rx="30" ry="20" fill="none" stroke="#e8b85c" stroke-width="4"/>`).join('') +
        `<ellipse cx="292" cy="196" rx="26" ry="15" fill="${C.plateShade}"/><ellipse cx="292" cy="192" rx="22" ry="11" fill="#f0ead2"/>`)),
    toast: svg(plate([[150, 140, -12], [206, 160, 6], [258, 140, 18]].map(([x, y, r]) => `<g transform="rotate(${r} ${x} ${y})"><rect x="${x - 38}" y="${y - 30}" width="76" height="60" rx="14" fill="${C.goldenDark}"/><rect x="${x - 30}" y="${y - 22}" width="60" height="44" rx="10" fill="${C.golden}"/></g>`).join('') +
        `<circle cx="160" cy="210" r="7" fill="#f4ecd9"/><circle cx="176" cy="216" r="6" fill="#f4ecd9"/>`)),
    strudel: svg(plate(`<path d="M120 170 q0 -46 60 -50 l80 0 q30 2 30 50 q0 40 -30 40 l-80 0 q-60 -4 -60 -40z" fill="#cf9a52"/>
<ellipse cx="290" cy="170" rx="22" ry="40" fill="#e3c27e"/><path d="M290 140 q-14 30 0 60 q14 -30 0 -60" fill="#b8742e"/>
${[0, 1, 2, 3].map((i) => `<path d="M${150 + i * 30} 128 l-10 80" stroke="#b47c3c" stroke-width="3"/>`).join('')}
<circle cx="140" cy="214" r="22" fill="#f6efdd"/><circle cx="182" cy="226" r="16" fill="#fffaf0"/><circle cx="130" cy="206" r="4" fill="#3b2a1a"/>`)),
    pancakes: svg(plate(`<rect x="120" y="124" width="170" height="38" rx="19" fill="#e0b06a"/><rect x="128" y="168" width="170" height="38" rx="19" fill="#d9a35b"/>
<path d="M132 134 q60 -6 140 0" stroke="#c68a42" stroke-width="3" fill="none"/>
${[[200, 214], [216, 220], [186, 222], [228, 210], [300, 140]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="7" fill="#3f3a68"/>`).join('')}
<ellipse cx="262" cy="216" rx="24" ry="12" fill="#f6efdd"/>`)),
    cake: svg(`<ellipse cx="200" cy="232" rx="140" ry="28" fill="${C.plateShade}"/><ellipse cx="200" cy="226" rx="140" ry="28" fill="${C.plate}"/>
<path d="M110 210 L290 210 L290 110 L110 150 Z" fill="#b97a3e"/>
${[0, 1, 2, 3].map((i) => `<path d="M110 ${166 + i * 12} L290 ${130 + i * 20}" stroke="#ecd9b3" stroke-width="5"/>`).join('')}
<path d="M110 150 L290 110 L290 100 L110 140 Z" fill="#8e5527"/>
${[[140, 140], [180, 130], [220, 122], [260, 112]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="3" fill="#d8b27a"/>`).join('')}`),
};

fs.mkdirSync(OUT, { recursive: true });
for (const [name, content] of Object.entries(art)) {
    fs.writeFileSync(path.join(OUT, `${name}.svg`), content);
}
console.log(`Vygenerováno ${Object.keys(art).length} ilustrací do ${OUT}`);
