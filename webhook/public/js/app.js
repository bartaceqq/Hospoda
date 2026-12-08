import { icon, hydrateIcons } from './icons.js';
import { createApi, connectEvents } from './api.js';

const TOKEN_KEY = 'pubsys.staffToken';

const ACTIVE_COLUMNS = [
    ['pending', 'Nové'],
    ['accepted', 'Přijaté'],
    ['preparing', 'Připravuje se'],
    ['ready', 'Připraveno'],
    ['delivering', 'Nese se'],
];

const FINISHED_COLUMNS = [
    ['delivered', 'Doručené'],
    ['cancelled', 'Zrušené'],
];

const STATUS_LABELS = {
    pending: 'Čeká na potvrzení',
    accepted: 'Přijato',
    preparing: 'Připravuje se',
    ready: 'Připraveno',
    delivering: 'Nese se ke stolu',
    delivered: 'Doručeno',
    cancelled: 'Zrušeno',
};

const WEBHOOK_STATUS_LABELS = {
    pending: 'Čeká na opakování',
    delivered: 'Doručeno',
    failed: 'Selhalo',
};

const state = {
    token: localStorage.getItem(TOKEN_KEY) || '',
    view: 'board',
    station: 'all',
    search: '',
    showFinished: false,
    webhookFilter: 'all',
    orders: [],
    calls: [],
    webhooks: [],
    stats: null,
    expandedWebhooks: new Set(),
    confirmCancelId: null,
    busyOrders: new Set(),
    sse: null,
    refreshTimer: null,
    reloadQueued: false,
};

const $ = (id) => document.getElementById(id);
const api = createApi(() => state.token);

// ---------- Pomocné funkce ----------

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

const money = (halere) => new Intl.NumberFormat('cs-CZ', {
    style: 'currency',
    currency: 'CZK',
    minimumFractionDigits: halere % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
}).format((Number(halere) || 0) / 100);

const formatTime = (iso) => {
    if (!iso) return '–';
    return new Date(iso).toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
};

const formatShortTime = (iso) => {
    if (!iso) return '–';
    return new Date(iso).toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit' });
};

const formatDuration = (seconds) => {
    if (seconds === null || seconds === undefined) return '–';
    const sec = Math.max(0, Math.round(seconds));
    if (sec < 60) return `${sec} s`;
    const min = Math.floor(sec / 60);
    const rem = sec % 60;
    return rem > 0 ? `${min} min ${rem} s` : `${min} min`;
};

const normalize = (text) => String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

function toast(message, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.innerHTML = `<span class="icon">${icon(type === 'error' ? 'alert' : 'check')}</span><span>${esc(message)}</span>`;
    $('toasts').append(el);
    setTimeout(() => el.remove(), type === 'error' ? 5500 : 3500);
}

function setConnectionState(connState) {
    const el = $('connection');
    el.dataset.state = connState;
    const labels = { online: 'Živě připojeno', connecting: 'Připojování…', offline: 'Odpojeno' };
    el.querySelector('.label').textContent = labels[connState] || connState;
}

// ---------- Přihlášení a relace ----------

function showLogin(errorText = '') {
    if (state.sse) {
        state.sse.close();
        state.sse = null;
    }
    if (state.refreshTimer) {
        clearInterval(state.refreshTimer);
        state.refreshTimer = null;
    }
    state.token = '';
    localStorage.removeItem(TOKEN_KEY);
    $('app').hidden = true;
    $('loginScreen').hidden = false;
    $('pinInput').value = '';
    const errEl = $('loginError');
    if (errorText) {
        errEl.textContent = errorText;
        errEl.hidden = false;
    } else {
        errEl.hidden = true;
    }
    $('pinInput').focus();
}

function enterApp() {
    $('loginScreen').hidden = true;
    $('app').hidden = false;
    startLiveUpdates();
    loadAllData();
}

function startLiveUpdates() {
    if (state.sse) state.sse.close();
    state.sse = connectEvents({
        getToken: () => state.token,
        onState: setConnectionState,
        onUnauthorized: () => showLogin('Relace vypršela. Přihlaste se prosím znovu.'),
        onEvent(eventName, payload) {
            if (eventName === 'order.created') {
                toast(`Nová objednávka – Stůl ${payload?.tableId ?? ''}`);
            } else if (eventName === 'waiter_call.created') {
                const label = payload?.reason === 'bill' ? 'chce platit' : 'přivolal obsluhu';
                toast(`Stůl ${payload?.tableId ?? ''} ${label}`);
            }
            scheduleReload();
        },
    });

    if (state.refreshTimer) clearInterval(state.refreshTimer);
    // Pravidelná obnova (aktualizuje i časy čekání na kartách, když je zrovna klid)
    state.refreshTimer = setInterval(() => {
        if (state.token) loadAllData(true);
    }, 15000);
}

function scheduleReload() {
    if (state.reloadQueued) return;
    state.reloadQueued = true;
    setTimeout(() => {
        state.reloadQueued = false;
        loadAllData(true);
    }, 120);
}

async function loadAllData(silent = false) {
    try {
        const [ordersRes, callsRes, webhooksRes, statsRes] = await Promise.all([
            api.orders(),
            api.waiterCalls(),
            api.webhooks('all'),
            api.stats(),
        ]);
        state.orders = ordersRes.orders || [];
        state.calls = callsRes.calls || [];
        state.webhooks = webhooksRes.webhooks || [];
        state.stats = statsRes;
        renderAll();
    } catch (err) {
        if (err.status === 401) {
            showLogin('Relace vypršela. Přihlaste se prosím znovu.');
            return;
        }
        if (!silent) toast(err.message, 'error');
    }
}

// ---------- Vykreslování navigace a odznaků ----------

function updateBadges() {
    const activeOrders = state.orders.filter((o) => o.status !== 'delivered' && o.status !== 'cancelled').length;
    const openCalls = state.calls.filter((c) => !c.handledAt).length;
    const problemWebhooks = state.webhooks.filter((w) => w.status === 'failed' || w.status === 'pending').length;

    const setBadge = (id, count) => {
        const el = $(id);
        el.textContent = String(count);
        el.hidden = count === 0;
    };

    setBadge('badgeOrders', activeOrders);
    setBadge('badgeCalls', openCalls);
    setBadge('badgeWebhooks', problemWebhooks);
}

function renderCallsStrip() {
    const openCalls = state.calls.filter((c) => !c.handledAt);
    const strip = $('callsStrip');
    if (openCalls.length === 0 || state.view === 'calls') {
        strip.hidden = true;
        strip.innerHTML = '';
        return;
    }

    strip.hidden = false;
    strip.innerHTML = `
        <div class="calls-strip-title">
            <span class="icon">${icon('bell')}</span>
            <span>Přivolání (${openCalls.length})</span>
        </div>
        ${openCalls.map((c) => `
            <div class="call-pill ${c.reason === 'bill' ? 'bill' : ''}">
                <strong>Stůl ${esc(c.tableId)}</strong>
                <span class="meta">${esc(c.reasonLabel)} · ${esc(c.waitingMinutes)} min</span>
                <button class="btn btn-olive" type="button" data-handle-call="${esc(c.id)}">Vyřízeno</button>
            </div>
        `).join('')}
    `;
}

// ---------- Tabule objednávek ----------

function filteredOrders() {
    const query = normalize(state.search).trim();
    return state.orders.filter((order) => {
        if (!state.showFinished && (order.status === 'delivered' || order.status === 'cancelled')) return false;
        if (state.station !== 'all' && !order.stations.includes(state.station)) return false;
        if (query) {
            const matchesId = normalize(order.id).includes(query);
            const matchesTable = `stul ${order.tableId}`.includes(query) || String(order.tableId) === query;
            const matchesItem = order.items.some(
                (i) => normalize(i.name).includes(query) || normalize(i.note).includes(query),
            );
            if (!matchesId && !matchesTable && !matchesItem) return false;
        }
        return true;
    });
}

function renderOrderCard(order) {
    const isBusy = state.busyOrders.has(order.id);
    const classes = ['card', `priority-${order.priority}`];
    if (order.isOverdue) classes.push('overdue');

    const tags = [];
    if (order.isOverdue) {
        tags.push(`<span class="tag tag-overdue"><span class="icon">${icon('alert')}</span>Dlouho čeká (${esc(order.statusWaitingMinutes)} min)</span>`);
    }
    if (order.activeCall === 'bill') {
        tags.push(`<span class="tag tag-bill"><span class="icon">${icon('receipt')}</span>Stůl chce platit</span>`);
    } else if (order.activeCall === 'service') {
        tags.push(`<span class="tag tag-service"><span class="icon">${icon('bell')}</span>Volá obsluhu</span>`);
    }
    if (order.stations.includes('bar')) {
        tags.push(`<span class="tag tag-bar"><span class="icon">${icon('beer')}</span>Bar</span>`);
    }
    if (order.stations.includes('kitchen')) {
        tags.push(`<span class="tag tag-kitchen"><span class="icon">${icon('plate')}</span>Kuchyně</span>`);
    }
    if (order.deliveryStatus === 'failed') {
        tags.push(`<span class="tag tag-webhook-err"><span class="icon">${icon('webhook')}</span>Webhook selhal</span>`);
    } else if (order.deliveryStatus === 'pending') {
        tags.push(`<span class="tag tag-webhook-wait"><span class="icon">${icon('webhook')}</span>Odesílám stav…</span>`);
    }

    const itemsHtml = order.items.map((item) => {
        const dimmed = state.station !== 'all' && item.station !== state.station;
        const stationLabel = item.station === 'bar' ? 'Bar' : 'Kuchyně';
        return `
            <li class="card-item ${dimmed ? 'dimmed' : ''}">
                <div class="card-item-row">
                    <span class="card-item-qty">${esc(item.quantity)}×</span>
                    <span class="card-item-name">${esc(item.name)}</span>
                    <span class="station-dot ${esc(item.station)}">${stationLabel}</span>
                </div>
                ${item.note ? `<div class="card-item-note"><span class="icon">${icon('note')}</span><span>${esc(item.note)}</span></div>` : ''}
            </li>
        `;
    }).join('');

    const actionsHtml = order.allowedTransitions.length > 0
        ? `<div class="card-actions">
            ${order.allowedTransitions.map((t) => {
                if (t.status === 'cancelled') {
                    const confirming = state.confirmCancelId === order.id;
                    return `<button class="btn btn-danger ${confirming ? 'confirming' : ''}" type="button"
                        data-cancel-order="${esc(order.id)}" ${isBusy ? 'disabled' : ''}>
                        <span class="icon">${icon('close')}</span>
                        <span>${confirming ? 'Potvrdit zrušení' : esc(t.label)}</span>
                    </button>`;
                }
                const btnClass = t.status === 'delivered' || t.status === 'ready' ? 'btn-olive' : 'btn-primary';
                return `<button class="btn ${btnClass}" type="button"
                    data-transition-order="${esc(order.id)}" data-target-status="${esc(t.status)}" ${isBusy ? 'disabled' : ''}>
                    <span class="icon">${icon(t.status === 'delivering' ? 'tray' : 'check')}</span>
                    <span>${esc(t.label)}</span>
                </button>`;
            }).join('')}
        </div>`
        : '';

    return `
        <article class="${classes.join(' ')}">
            <div class="card-head">
                <div>
                    <div class="card-table">Stůl ${esc(order.tableId)}</div>
                    <div class="card-meta">
                        <span>#${esc(order.id.slice(0, 6))}</span>
                        <span>· ${esc(formatShortTime(order.receivedAt))}</span>
                        <span>· čeká ${esc(order.waitingMinutes)} min</span>
                        <span>· odhad ~${esc(order.estimatedPrepMin)} min</span>
                    </div>
                </div>
                <div class="card-price">${esc(money(order.total))}</div>
            </div>
            ${tags.length ? `<div class="card-tags">${tags.join('')}</div>` : ''}
            <ul class="card-items">${itemsHtml}</ul>
            ${actionsHtml}
        </article>
    `;
}

function renderBoard() {
    // Počty aktivních objednávek pro tlačítka filtru stanic
    const visibleScope = state.orders.filter((o) => state.showFinished || (o.status !== 'delivered' && o.status !== 'cancelled'));
    $('countAll').textContent = String(visibleScope.length);
    $('countBar').textContent = String(visibleScope.filter((o) => o.stations.includes('bar')).length);
    $('countKitchen').textContent = String(visibleScope.filter((o) => o.stations.includes('kitchen')).length);

    const list = filteredOrders();
    const columns = state.showFinished ? [...ACTIVE_COLUMNS, ...FINISHED_COLUMNS] : ACTIVE_COLUMNS;
    const board = $('orderBoard');
    board.classList.toggle('with-finished', state.showFinished);

    board.innerHTML = columns.map(([status, title]) => {
        const colOrders = list.filter((o) => o.status === status);
        return `
            <section class="column" data-status="${esc(status)}">
                <header class="col-head">
                    <h2>${esc(title)}</h2>
                    <span class="col-count">${colOrders.length}</span>
                </header>
                ${colOrders.length
                    ? colOrders.map(renderOrderCard).join('')
                    : '<div class="col-empty">Žádné objednávky</div>'}
            </section>
        `;
    }).join('');
}

// ---------- Přivolání obsluhy ----------

function renderCallsView() {
    const open = state.calls.filter((c) => !c.handledAt);
    const handled = state.calls.filter((c) => Boolean(c.handledAt));

    const renderCallCard = (c) => `
        <article class="call-card ${c.reason === 'bill' ? 'bill' : ''} ${c.handledAt ? 'handled' : ''}">
            <div class="call-card-top">
                <strong>Stůl ${esc(c.tableId)}</strong>
                <span class="call-meta">${esc(formatShortTime(c.createdAt))} · ${esc(c.waitingMinutes)} min</span>
            </div>
            <div class="call-reason">
                <span class="icon">${icon(c.reason === 'bill' ? 'receipt' : 'bell')}</span>
                <span>${esc(c.reasonLabel)}</span>
            </div>
            ${c.handledAt
                ? `<div class="call-meta">Vyřízeno v ${esc(formatTime(c.handledAt))}</div>`
                : `<button class="btn btn-olive btn-block" type="button" data-handle-call="${esc(c.id)}">
                    <span class="icon">${icon('check')}</span><span>Označit jako vyřízené</span>
                </button>`}
        </article>
    `;

    $('callsView').innerHTML = `
        <div class="section-head">
            <h2>Nevyřízená přivolání (${open.length})</h2>
        </div>
        ${open.length
            ? `<div class="calls-grid">${open.map(renderCallCard).join('')}</div>`
            : '<div class="empty"><strong>Žádná čekající přivolání</strong>Všechny stoly jsou obslouženy.</div>'}

        <div class="section-head">
            <h2>Vyřízená přivolání (${handled.length})</h2>
        </div>
        ${handled.length
            ? `<div class="calls-grid">${handled.slice(0, 30).map(renderCallCard).join('')}</div>`
            : '<div class="empty">Zatím žádná vyřízená přivolání.</div>'}
    `;
}

// ---------- Historie webhooků ----------

function renderWebhooksView() {
    const counts = {
        all: state.webhooks.length,
        failed: state.webhooks.filter((w) => w.status === 'failed').length,
        pending: state.webhooks.filter((w) => w.status === 'pending').length,
        delivered: state.webhooks.filter((w) => w.status === 'delivered').length,
    };

    const shown = state.webhookFilter === 'all'
        ? state.webhooks
        : state.webhooks.filter((w) => w.status === state.webhookFilter);

    const filterBtns = [
        ['all', 'Vše', counts.all],
        ['failed', 'Selhalo', counts.failed],
        ['pending', 'Čeká', counts.pending],
        ['delivered', 'Doručeno', counts.delivered],
    ];

    $('webhooksView').innerHTML = `
        <div class="section-head">
            <h2>Historie doručování webhooků</h2>
            <div class="segmented" role="group" aria-label="Filtr webhooků">
                ${filterBtns.map(([key, label, n]) => `
                    <button class="seg-btn" type="button" data-wh-filter="${key}" aria-pressed="${state.webhookFilter === key}">
                        <span>${esc(label)}</span><span class="seg-count">${n}</span>
                    </button>
                `).join('')}
            </div>
        </div>

        <div class="kpi-grid">
            <div class="kpi-card ok"><span>Doručeno</span><strong>${counts.delivered}</strong></div>
            <div class="kpi-card warn"><span>Čeká na opakování</span><strong>${counts.pending}</strong></div>
            <div class="kpi-card danger"><span>Trvale selhalo</span><strong>${counts.failed}</strong></div>
        </div>

        ${shown.length ? `<div class="webhook-list">${shown.map((w) => {
            const expanded = state.expandedWebhooks.has(w.eventId);
            const targetLabel = STATUS_LABELS[w.targetStatus] || w.targetStatus || '–';
            const canRetry = w.status === 'failed' || w.status === 'pending';
            return `
                <article class="webhook-row">
                    <div class="webhook-top">
                        <span class="status-chip ${esc(w.status)}">${esc(WEBHOOK_STATUS_LABELS[w.status] || w.status)}</span>
                        <span class="webhook-title">
                            ${w.tableId ? `Stůl ${esc(w.tableId)} · ` : ''}${esc(targetLabel)} (v${esc(w.version)})
                        </span>
                        <span class="webhook-sub">eventId: ${esc(w.eventId.slice(0, 8))} · pokusů: ${esc(w.attemptsHistory.length)}</span>
                        ${w.nextAttemptAt ? `<span class="webhook-sub">další pokus: ${esc(formatTime(w.nextAttemptAt))}</span>` : ''}
                        <div class="webhook-actions">
                            <button class="btn btn-quiet btn-compact" type="button" data-toggle-wh="${esc(w.eventId)}">
                                <span>${expanded ? 'Skrýt pokusy' : `Pokusy (${w.attemptsHistory.length})`}</span>
                            </button>
                            ${canRetry ? `
                                <button class="btn btn-primary btn-compact" type="button" data-retry-wh="${esc(w.eventId)}">
                                    <span class="icon">${icon('refresh')}</span><span>Zkusit znovu</span>
                                </button>
                            ` : ''}
                        </div>
                    </div>
                    <div class="webhook-sub" style="margin-top:6px">
                        Objednávka: ${esc(w.orderId)} · Cíl: ${esc(w.callbackUrl)} · Vytvořeno: ${esc(formatTime(w.createdAt))}
                    </div>
                    ${w.lastError ? `<div class="webhook-error">Poslední chyba: ${esc(w.lastError)}</div>` : ''}
                    ${expanded ? `
                        <div class="attempts-box">
                            ${w.attemptsHistory.length ? `
                                <table class="attempts-table">
                                    <thead>
                                        <tr><th>Pokus</th><th>Čas</th><th>HTTP</th><th>Trvání</th><th>Chyba / odpověď</th></tr>
                                    </thead>
                                    <tbody>
                                        ${w.attemptsHistory.map((a) => `
                                            <tr>
                                                <td>#${esc(a.attempt)}</td>
                                                <td>${esc(formatTime(a.attemptedAt))}</td>
                                                <td>${a.responseStatus !== null ? esc(a.responseStatus) : '–'}</td>
                                                <td>${esc(a.durationMs)} ms</td>
                                                <td>${esc(a.error || a.responseBody || 'OK')}</td>
                                            </tr>
                                        `).join('')}
                                    </tbody>
                                </table>
                            ` : '<div class="col-empty">Zatím neproběhl žádný pokus.</div>'}
                        </div>
                    ` : ''}
                </article>
            `;
        }).join('')}</div>` : '<div class="empty"><strong>Žádné záznamy</strong>V historii doručování zatím nic není.</div>'}
    `;
}

// ---------- Statistiky ----------

function renderStatsView() {
    const s = state.stats;
    if (!s) {
        $('statsView').innerHTML = '<div class="empty">Načítání statistik…</div>';
        return;
    }

    const maxStatusCount = Math.max(1, ...Object.values(s.countsByStatus || {}));
    const statusOrder = ['pending', 'accepted', 'preparing', 'ready', 'delivering', 'delivered', 'cancelled'];

    $('statsView').innerHTML = `
        <div class="section-head">
            <h2>Provozní statistiky</h2>
        </div>

        <div class="kpi-grid">
            <div class="kpi-card ok">
                <span>Tržba dnes (jen doručené)</span>
                <strong>${esc(money(s.revenueToday))}</strong>
            </div>
            <div class="kpi-card">
                <span>Průměrná doba (čeká → doručeno)</span>
                <strong>${esc(formatDuration(s.avgDeliverySeconds))}</strong>
            </div>
            <div class="kpi-card ${s.openWaiterCalls > 0 ? 'warn' : ''}">
                <span>Nevyřízená přivolání</span>
                <strong>${esc(s.openWaiterCalls)}</strong>
            </div>
            <div class="kpi-card ${s.webhooks.failed > 0 ? 'danger' : (s.webhooks.pending > 0 ? 'warn' : 'ok')}">
                <span>Webhooky (čeká / selhalo)</span>
                <strong>${esc(s.webhooks.pending)} / ${esc(s.webhooks.failed)}</strong>
            </div>
        </div>

        <div class="stats-columns">
            <section class="panel">
                <h3>Objednávky podle stavu</h3>
                <div class="status-bars">
                    ${statusOrder.map((st) => {
                        const count = s.countsByStatus[st] || 0;
                        const pct = Math.round((count / maxStatusCount) * 100);
                        return `
                            <div class="status-bar-row">
                                <span>${esc(STATUS_LABELS[st])}</span>
                                <div class="bar-track"><div class="bar-fill ${esc(st)}" style="width:${pct}%"></div></div>
                                <strong>${esc(count)}</strong>
                            </div>
                        `;
                    }).join('')}
                </div>
            </section>

            <section class="panel">
                <h3>Nejprodávanější položky</h3>
                ${s.topItems.length ? `
                    <table class="stats-table">
                        <thead>
                            <tr><th>#</th><th>Položka</th><th>Stanice</th><th class="num">Ks</th><th class="num">Tržba</th></tr>
                        </thead>
                        <tbody>
                            ${s.topItems.map((item, idx) => `
                                <tr>
                                    <td>${idx + 1}.</td>
                                    <td>${esc(item.name)}</td>
                                    <td><span class="station-dot ${esc(item.station)}">${item.station === 'bar' ? 'Bar' : 'Kuchyně'}</span></td>
                                    <td class="num"><strong>${esc(item.quantity)}</strong></td>
                                    <td class="num">${esc(money(item.revenue))}</td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                ` : '<div class="empty">Zatím žádné objednané položky.</div>'}
            </section>
        </div>
    `;
}

function renderAll() {
    updateBadges();
    renderCallsStrip();
    renderBoard();
    if (state.view === 'calls') renderCallsView();
    if (state.view === 'webhooks') renderWebhooksView();
    if (state.view === 'stats') renderStatsView();
}

function switchView(nextView) {
    state.view = nextView;
    document.querySelectorAll('.tab[data-view]').forEach((tab) => {
        tab.setAttribute('aria-selected', String(tab.dataset.view === nextView));
    });
    $('boardView').hidden = nextView !== 'board';
    $('callsView').hidden = nextView !== 'calls';
    $('webhooksView').hidden = nextView !== 'webhooks';
    $('statsView').hidden = nextView !== 'stats';
    renderAll();
}

// ---------- Akce obsluhy ----------

async function transitionOrder(orderId, targetStatus) {
    state.busyOrders.add(orderId);
    state.confirmCancelId = null;
    renderBoard();
    try {
        await api.setOrderStatus(orderId, targetStatus);
        toast(`Stav změněn na „${STATUS_LABELS[targetStatus] || targetStatus}“`);
        await loadAllData(true);
    } catch (err) {
        if (err.status === 401) showLogin('Relace vypršela. Přihlaste se prosím znovu.');
        else toast(err.message, 'error');
    } finally {
        state.busyOrders.delete(orderId);
        renderBoard();
    }
}

async function handleCall(callId) {
    try {
        await api.handleWaiterCall(callId);
        toast('Přivolání označeno jako vyřízené');
        await loadAllData(true);
    } catch (err) {
        if (err.status === 401) showLogin('Relace vypršela.');
        else toast(err.message, 'error');
    }
}

async function retryWebhook(eventId) {
    try {
        await api.retryWebhook(eventId);
        toast('Webhook zařazen k okamžitému opakování');
        await loadAllData(true);
    } catch (err) {
        if (err.status === 401) showLogin('Relace vypršela.');
        else toast(err.message, 'error');
    }
}

// ---------- Události DOM ----------

function bindEvents() {
    // Přihlášení PINem + dotyková klávesnice
    $('loginForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const pin = $('pinInput').value.trim();
        if (!pin) return;
        $('loginBtn').disabled = true;
        $('loginError').hidden = true;
        try {
            const res = await api.login(pin);
            state.token = res.token;
            localStorage.setItem(TOKEN_KEY, res.token);
            enterApp();
        } catch (err) {
            $('loginError').textContent = err.message;
            $('loginError').hidden = false;
            $('pinInput').value = '';
            $('pinInput').focus();
        } finally {
            $('loginBtn').disabled = false;
        }
    });

    $('keypad').addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-key]');
        if (!btn) return;
        const key = btn.dataset.key;
        const input = $('pinInput');
        if (key === 'clear') input.value = '';
        else if (key === 'back') input.value = input.value.slice(0, -1);
        else if (input.value.length < 16) input.value += key;
        input.focus();
    });

    // Navigace
    document.querySelectorAll('.tab[data-view]').forEach((tab) => {
        tab.addEventListener('click', () => switchView(tab.dataset.view));
    });

    $('refreshBtn').addEventListener('click', () => loadAllData(false));

    $('logoutBtn').addEventListener('click', async () => {
        try { await api.logout(); } catch { /* nevadí */ }
        showLogin();
    });

    // Filtry tabule
    document.querySelectorAll('.seg-btn[data-station]').forEach((btn) => {
        btn.addEventListener('click', () => {
            state.station = btn.dataset.station;
            document.querySelectorAll('.seg-btn[data-station]').forEach((b) => {
                b.setAttribute('aria-pressed', String(b === btn));
            });
            renderBoard();
        });
    });

    $('searchInput').addEventListener('input', (e) => {
        state.search = e.target.value;
        renderBoard();
    });

    $('showFinished').addEventListener('change', (e) => {
        state.showFinished = e.target.checked;
        renderBoard();
    });

    // Delegované kliknutí uvnitř aplikace
    $('app').addEventListener('click', (e) => {
        const transBtn = e.target.closest('[data-transition-order]');
        if (transBtn) {
            transitionOrder(transBtn.dataset.transitionOrder, transBtn.dataset.targetStatus);
            return;
        }

        const cancelBtn = e.target.closest('[data-cancel-order]');
        if (cancelBtn) {
            const id = cancelBtn.dataset.cancelOrder;
            if (state.confirmCancelId === id) {
                transitionOrder(id, 'cancelled');
            } else {
                state.confirmCancelId = id;
                renderBoard();
            }
            return;
        }

        const callBtn = e.target.closest('[data-handle-call]');
        if (callBtn) {
            handleCall(callBtn.dataset.handleCall);
            return;
        }

        const whFilter = e.target.closest('[data-wh-filter]');
        if (whFilter) {
            state.webhookFilter = whFilter.dataset.whFilter;
            renderWebhooksView();
            return;
        }

        const toggleWh = e.target.closest('[data-toggle-wh]');
        if (toggleWh) {
            const id = toggleWh.dataset.toggleWh;
            if (state.expandedWebhooks.has(id)) state.expandedWebhooks.delete(id);
            else state.expandedWebhooks.add(id);
            renderWebhooksView();
            return;
        }

        const retryWh = e.target.closest('[data-retry-wh]');
        if (retryWh) {
            retryWebhook(retryWh.dataset.retryWh);
            return;
        }

        if (state.confirmCancelId) {
            state.confirmCancelId = null;
            renderBoard();
        }
    });
}

// ---------- Start aplikace ----------

async function init() {
    hydrateIcons();
    bindEvents();

    if (state.token) {
        try {
            await api.session();
            enterApp();
            return;
        } catch {
            // token už neplatí
        }
    }
    showLogin();
}

init();
