import { icon, hydrateIcons } from './icons.js';
import { createApi } from './api.js';
import { createSocket } from './socket.js';

// ---------- Stav aplikace ----------

const STEPS = [
    ['pending', 'Objednáno'],
    ['accepted', 'Přijato'],
    ['preparing', 'Připravuje se'],
    ['ready', 'Připraveno'],
    ['delivering', 'Nese se'],
    ['delivered', 'Doručeno'],
];
const FINISHED = new Set(['delivered', 'cancelled']);

const state = {
    token: null,
    table: null,
    menu: { categories: [], products: [] },
    category: 'all',
    search: '',
    cart: [],                 // [{ key, productId, quantity, note }]
    openNotes: new Set(),     // klíče řádků s otevřenou poznámkou
    orders: new Map(),        // id -> objednávka
    partnerOnline: null,
    submitting: false,
    pendingRequestId: null,   // stejné ID při opakovaném odeslání = žádná duplicitní objednávka
};

const $ = (id) => document.getElementById(id);
const app = $('app');

// ---------- Pomocné funkce ----------

const money = (halere) => new Intl.NumberFormat('cs-CZ', {
    style: 'currency',
    currency: 'CZK',
    minimumFractionDigits: halere % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
}).format(halere / 100);

const time = (iso) => new Date(iso).toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit' });

const esc = (value) => String(value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

// crypto.randomUUID() funguje jen na HTTPS/localhost – v LAN po HTTP použijeme getRandomValues
function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const normalize = (text) => text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const productById = (id) => state.menu.products.find((p) => p.id === id);

function toast(message, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.innerHTML = `<span class="icon">${icon(type === 'error' ? 'alert' : 'check')}</span><span>${esc(message)}</span>`;
    $('toasts').append(el);
    setTimeout(() => el.remove(), type === 'error' ? 6000 : 4000);
}

// ---------- Token tabletu ----------

function loadToken() {
    const params = new URLSearchParams(location.search);
    const fromUrl = params.get('token');
    if (fromUrl) {
        localStorage.setItem('pubsys.token', fromUrl);
        // Token z adresy hned odstraníme, aby nebyl vidět ani v historii
        history.replaceState(null, '', location.pathname);
        return fromUrl;
    }
    return localStorage.getItem('pubsys.token');
}

function showLock() {
    $('lockScreen').hidden = false;
}

// ---------- Košík (uložený v localStorage, přežije obnovení stránky) ----------

function saveCart() {
    localStorage.setItem('pubsys.cart', JSON.stringify(state.cart));
}

function loadCart() {
    try {
        const saved = JSON.parse(localStorage.getItem('pubsys.cart') || '[]');
        state.cart = saved.filter((line) => productById(line.productId)?.available);
    } catch {
        state.cart = [];
    }
}

function addToCart(productId) {
    // Bez poznámky se stejný produkt sčítá do jednoho řádku
    const line = state.cart.find((l) => l.productId === productId && !l.note);
    if (line) line.quantity = Math.min(line.quantity + 1, 20);
    else state.cart.push({ key: uuid(), productId, quantity: 1, note: '' });
    saveCart();
    renderCart();
    renderMenu();
}

function changeQuantity(key, delta) {
    const line = state.cart.find((l) => l.key === key);
    if (!line) return;
    line.quantity += delta;
    if (line.quantity <= 0) state.cart = state.cart.filter((l) => l.key !== key);
    line.quantity = Math.min(line.quantity, 20);
    saveCart();
    renderCart();
    renderMenu();
}

function removeLine(key) {
    state.cart = state.cart.filter((l) => l.key !== key);
    saveCart();
    renderCart();
    renderMenu();
}

const cartTotal = () => state.cart.reduce((sum, l) => sum + (productById(l.productId)?.price || 0) * l.quantity, 0);
const cartCount = () => state.cart.reduce((sum, l) => sum + l.quantity, 0);

// ---------- Vykreslení: kategorie a nabídka ----------

function renderCategories() {
    const items = [{ id: 'all', name: 'Celá nabídka', icon: 'all' }, ...state.menu.categories];
    $('categories').innerHTML = items.map((c) => `
        <button class="category" type="button" data-category="${c.id}" aria-current="${String(state.category) === String(c.id)}">
            <span class="icon">${icon(c.icon)}</span>${esc(c.name)}
        </button>`).join('');
}

function productCard(p) {
    const inCart = state.cart.filter((l) => l.productId === p.id).reduce((s, l) => s + l.quantity, 0);
    const allergens = p.allergens ? ` · alergeny ${esc(p.allergens)}` : '';
    return `
        <article class="product ${p.available ? '' : 'unavailable'}">
            ${inCart ? `<span class="in-cart">${inCart}× v košíku</span>` : ''}
            <img src="/img/products/${esc(p.image)}.svg" alt="" loading="lazy" width="400" height="300">
            <div class="product-body">
                <h3>${esc(p.name)}</h3>
                <div class="product-meta">${esc(p.portion)}${allergens}</div>
                <p class="product-desc">${esc(p.description)}</p>
                <div class="product-foot">
                    <span class="price">${money(p.price)}</span>
                    ${p.available
                        ? `<button class="btn btn-primary add-btn" type="button" data-add="${p.id}"><span class="icon">${icon('plus')}</span>Přidat</button>`
                        : '<span class="sold-out">Vyprodáno</span>'}
                </div>
            </div>
        </article>`;
}

function renderMenu() {
    const view = $('menuView');
    const query = normalize(state.search.trim());

    if (query) {
        const found = state.menu.products.filter((p) =>
            normalize(`${p.name} ${p.description}`).includes(query));
        view.innerHTML = `
            <section class="menu-section">
                <div class="section-head"><h2>Hledání</h2><span>${found.length} ${found.length === 1 ? 'položka' : 'položek'}</span></div>
                ${found.length
                    ? `<div class="grid">${found.map(productCard).join('')}</div>`
                    : `<div class="empty"><strong>Nic jsme nenašli</strong>Zkuste jiný výraz, třeba „pivo“ nebo „knedlík“.</div>`}
            </section>`;
        return;
    }

    const categories = state.category === 'all'
        ? state.menu.categories
        : state.menu.categories.filter((c) => c.id === state.category);

    view.innerHTML = categories.map((c) => {
        const products = state.menu.products.filter((p) => p.categoryId === c.id);
        return `
            <section class="menu-section" id="cat-${c.id}">
                <div class="section-head"><h2>${esc(c.name)}</h2><span>${products.length} položek</span></div>
                <div class="grid">${products.map(productCard).join('')}</div>
            </section>`;
    }).join('');
}

// ---------- Vykreslení: košík ----------

function renderCart() {
    const lines = $('cartLines');

    if (state.cart.length === 0) {
        lines.innerHTML = '<div class="empty"><strong>Košík je prázdný</strong>Vyberte si z nabídky a přidejte položky tlačítkem Přidat.</div>';
    } else {
        lines.innerHTML = state.cart.map((line) => {
            const p = productById(line.productId);
            const noteOpen = state.openNotes.has(line.key);
            return `
                <div class="line" data-key="${line.key}">
                    <div class="line-top">
                        <div>
                            <div class="line-name">${esc(p.name)}</div>
                            <div class="line-unit">${money(p.price)} / ${esc(p.portion)}</div>
                        </div>
                        <div class="line-sum">${money(p.price * line.quantity)}</div>
                    </div>
                    <div class="line-controls">
                        <button class="icon-btn small" type="button" data-qty="-1" aria-label="Ubrat">${icon('minus')}</button>
                        <span class="qty">${line.quantity}</span>
                        <button class="icon-btn small" type="button" data-qty="1" aria-label="Přidat" ${line.quantity >= 20 ? 'disabled' : ''}>${icon('plus')}</button>
                        <span class="spacer"></span>
                        <button class="btn btn-quiet note-btn ${line.note ? 'has-note' : ''}" type="button" data-note>
                            <span class="icon">${icon('note')}</span>Poznámka
                        </button>
                        <button class="icon-btn small" type="button" data-remove aria-label="Odebrat">${icon('trash')}</button>
                    </div>
                    ${noteOpen
                        ? `<textarea rows="2" maxlength="140" placeholder="Např. bez cibule, dobře propečené…" data-note-input>${esc(line.note)}</textarea>`
                        : (line.note ? `<div class="line-note">„${esc(line.note)}“</div>` : '')}
                </div>`;
        }).join('');
    }

    const total = money(cartTotal());
    const count = cartCount();
    $('cartTotal').textContent = total;
    $('submitOrder').disabled = state.cart.length === 0 || state.submitting;
    $('submitOrder').textContent = state.submitting ? 'Odesílám…' : 'Odeslat objednávku';
    $('cartBar').hidden = count === 0;
    $('cartBarCount').textContent = `${count} ${count === 1 ? 'položka' : count < 5 ? 'položky' : 'položek'}`;
    $('cartBarTotal').textContent = total;
    if (count === 0) app.classList.remove('cart-open');
}

// ---------- Vykreslení: objednávky ----------

function deliveryNote(order) {
    if (order.deliveryState === 'delivered' || FINISHED.has(order.status)) return '';
    if (order.deliveryState === 'failed') {
        return `<div class="delivery-note failed"><span class="icon">${icon('alert')}</span>Objednávku se nepodařilo předat obsluze. Přivolejte prosím obsluhu.</div>`;
    }
    return `<div class="delivery-note"><span class="icon">${icon('clock')}</span>Objednávka je uložená, ale zatím nebyla předána obsluze. Zkoušíme to znovu automaticky.</div>`;
}

function orderCard(order) {
    const current = STEPS.findIndex(([s]) => s === order.status);
    const steps = order.status === 'cancelled' ? '' : `
        <ol class="steps">
            ${STEPS.map(([, label], i) => `
                <li class="step ${i <= current ? 'reached' : ''} ${i === current ? 'current' : ''}">
                    <span class="mark"></span><span class="label">${label}</span>
                </li>`).join('')}
        </ol>`;

    return `
        <article class="order ${FINISHED.has(order.status) ? 'done' : ''}">
            <div class="order-head">
                <span class="order-id">#${esc(order.shortId)}</span>
                <span class="status-chip" data-status="${order.status}">${esc(order.statusLabel)}</span>
                <span class="order-time">${time(order.createdAt)}</span>
                <span class="order-total">${money(order.total)}</span>
            </div>
            ${deliveryNote(order)}
            ${steps}
            <ul class="order-items">
                ${order.items.map((i) => `
                    <li>
                        <span class="q">${i.quantity}×</span>
                        <span class="n">${esc(i.name)}${i.note ? `<em>${esc(i.note)}</em>` : ''}</span>
                        <span class="p">${money(i.unitPrice * i.quantity)}</span>
                    </li>`).join('')}
            </ul>
        </article>`;
}

function renderOrders() {
    const orders = [...state.orders.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const active = orders.filter((o) => !FINISHED.has(o.status));
    const done = orders.filter((o) => FINISHED.has(o.status));
    const spent = orders.filter((o) => o.status !== 'cancelled').reduce((s, o) => s + o.total, 0);

    $('activeCount').hidden = active.length === 0;
    $('activeCount').textContent = active.length;

    if (orders.length === 0) {
        $('ordersView').innerHTML = '<div class="empty"><strong>Zatím žádné objednávky</strong>Po odeslání tu uvidíte, jak se vaše objednávka připravuje.</div>';
        return;
    }

    $('ordersView').innerHTML = `
        <div class="orders-summary">
            <div><span>Útrata této návštěvy</span><strong>${money(spent)}</strong></div>
            <div><span>Objednávek</span><strong>${orders.length}</strong></div>
            <div><span>Rozpracované</span><strong>${active.length}</strong></div>
        </div>
        ${active.length ? `
            <section class="orders-group">
                <div class="section-head"><h2>Aktivní</h2></div>
                <div class="orders-list">${active.map(orderCard).join('')}</div>
            </section>` : ''}
        ${done.length ? `
            <section class="orders-group">
                <div class="section-head"><h2>Dokončené</h2></div>
                <div class="orders-list">${done.map(orderCard).join('')}</div>
            </section>` : ''}`;
}

function setView(view) {
    app.dataset.view = view;
    $('menuView').hidden = view !== 'menu';
    $('ordersView').hidden = view !== 'orders';
    document.querySelectorAll('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.view === view)));
}

function setConnection(status) {
    const labels = { connecting: 'Připojování…', reconnecting: 'Obnovuji spojení…', online: 'Připojeno', offline: 'Bez spojení' };
    const el = $('connection');
    el.dataset.state = status === 'reconnecting' ? 'connecting' : status;
    el.querySelector('.label').textContent = labels[status];
}

function setPartner(online) {
    state.partnerOnline = online;
    $('partnerBanner').hidden = online !== false;
}

function showDeliveryNotice(order) {
    const names = order.items.map((i) => `${i.quantity}× ${i.name}`).join(', ');
    $('noticeText').textContent = `Objednávka #${order.shortId}: ${names}`;
    $('deliveryNotice').hidden = false;
    clearTimeout(showDeliveryNotice.timer);
    showDeliveryNotice.timer = setTimeout(() => { $('deliveryNotice').hidden = true; }, 15000);
}

// ---------- Zprávy ze serveru (WebSocket) ----------

function handleMessage({ type, data }) {
    switch (type) {
        case 'session.authenticated':
            state.table = data;
            $('tableName').textContent = data.tableName;
            break;

        case 'orders.snapshot':
            // Snapshot je vždy pravda – po znovupřipojení nahradí vše, co jsme měli
            state.orders = new Map(data.orders.map((o) => [o.id, o]));
            if (data.partner) setPartner(data.partner.online);
            renderOrders();
            break;

        case 'order.created':
            state.orders.set(data.order.id, data.order);
            renderOrders();
            break;

        case 'order.updated': {
            const previous = state.orders.get(data.orderId);
            // Starší verze nesmí přepsat novější (ochrana i na straně klienta)
            if (previous && previous.version > data.version) break;
            state.orders.set(data.orderId, data.order);
            renderOrders();
            if (previous && previous.status !== data.status) {
                if (data.status === 'delivering') showDeliveryNotice(data.order);
                else toast(`Objednávka #${data.order.shortId}: ${data.statusLabel}`);
            } else if (previous?.deliveryState !== 'delivered' && data.deliveryState === 'delivered' && data.status === 'pending') {
                toast(`Objednávka #${data.order.shortId} byla předána obsluze`);
            }
            break;
        }

        case 'partner.status':
            setPartner(data.online);
            break;

        case 'waiter.called':
            toast(data.reason === 'bill' ? 'Obsluha přinese účet' : 'Obsluha je přivolaná');
            break;

        case 'session.visit_closed':
            state.cart = [];
            saveCart();
            renderCart();
            renderMenu();
            setView('menu');
            break;

        case 'error':
            if (data.code !== 'unauthorized') toast(data.message, 'error');
            break;
    }
}

// ---------- Akce uživatele ----------

async function submitOrder(api) {
    if (state.submitting || state.cart.length === 0) return;
    state.submitting = true;
    state.pendingRequestId ||= uuid();
    renderCart();

    try {
        const items = state.cart.map((l) => ({ productId: l.productId, quantity: l.quantity, note: l.note }));
        const { order, partner } = await api.createOrder(items, state.pendingRequestId);
        state.orders.set(order.id, order);
        state.cart = [];
        state.openNotes.clear();
        state.pendingRequestId = null;
        saveCart();
        renderOrders();
        renderMenu();
        setView('orders');
        app.classList.remove('cart-open');
        toast(partner.online === false
            ? 'Objednávka je uložená. Obsluze ji předáme, jakmile bude dostupná.'
            : 'Objednávka odeslána');
    } catch (err) {
        if (err.code !== 'network') state.pendingRequestId = null;
        if (err.code === 'product_unavailable') {
            // Produkt mezitím došel – aktualizujeme nabídku a odebereme ho z košíku
            state.menu = await api.menu().catch(() => state.menu);
            loadCart();
            renderMenu();
        }
        if (err.status === 401) showLock();
        toast(err.message, 'error');
    } finally {
        state.submitting = false;
        renderCart();
    }
}

function bindEvents(api) {
    $('categories').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-category]');
        if (!btn) return;
        state.category = btn.dataset.category === 'all' ? 'all' : Number(btn.dataset.category);
        state.search = '';
        $('search').value = '';
        renderCategories();
        renderMenu();
        setView('menu');
        $('menuView').scrollTo({ top: 0 });
    });

    $('search').addEventListener('input', (e) => {
        state.search = e.target.value;
        setView('menu');
        renderMenu();
    });

    document.querySelectorAll('.tab').forEach((tab) => {
        tab.addEventListener('click', () => setView(tab.dataset.view));
    });

    $('menuView').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-add]');
        if (btn) addToCart(Number(btn.dataset.add));
    });

    $('cartLines').addEventListener('click', (e) => {
        const line = e.target.closest('.line');
        if (!line) return;
        const key = line.dataset.key;
        const qty = e.target.closest('[data-qty]');
        if (qty) return changeQuantity(key, Number(qty.dataset.qty));
        if (e.target.closest('[data-remove]')) return removeLine(key);
        if (e.target.closest('[data-note]')) {
            if (state.openNotes.has(key)) state.openNotes.delete(key);
            else state.openNotes.add(key);
            renderCart();
            line.parentElement.querySelector(`[data-key="${key}"] textarea`)?.focus();
        }
    });

    $('cartLines').addEventListener('input', (e) => {
        if (!e.target.matches('[data-note-input]')) return;
        const line = state.cart.find((l) => l.key === e.target.closest('.line').dataset.key);
        line.note = e.target.value.slice(0, 140);
        saveCart();
    });

    $('submitOrder').addEventListener('click', () => submitOrder(api));
    $('cartBar').addEventListener('click', () => app.classList.add('cart-open'));
    $('cartClose').addEventListener('click', () => app.classList.remove('cart-open'));
    $('noticeClose').addEventListener('click', () => { $('deliveryNotice').hidden = true; });

    document.querySelectorAll('[data-waiter]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            btn.disabled = true;
            try {
                await api.callWaiter(btn.dataset.waiter);
            } catch (err) {
                toast(err.message, 'error');
            } finally {
                setTimeout(() => { btn.disabled = false; }, 3000);
            }
        });
    });
}

// ---------- Start ----------

async function start() {
    hydrateIcons();
    state.token = loadToken();
    if (!state.token) return showLock();

    const api = createApi(state.token);
    bindEvents(api);

    try {
        state.menu = await api.menu();
    } catch (err) {
        toast(err.message, 'error');
    }
    loadCart();
    renderCategories();
    renderMenu();
    renderCart();
    renderOrders();

    createSocket({
        token: state.token,
        onMessage: handleMessage,
        onStateChange: setConnection,
        onUnauthorized() {
            localStorage.removeItem('pubsys.token');
            showLock();
        },
    });
}

start();
