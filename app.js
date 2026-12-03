import { Store, uid, cloudConfigured } from './store.js';
import { computeShares, computeBalances, suggestTransfers, parseNum, toCents, isoDate, recurLabel, roundHalfEven, spreadParts } from './calc.js';
import { getRate, CURRENCIES } from './fx.js';
import { isFuelCategory, fuelSegments, fuelSummary, lastOdometer } from './fuel.js';
import { addMonths, maintStatus, isRepairCategory, expenseMonths, remindDate, MAINT_PRESETS, icsFor } from './maint.js';
import { readTricount, splitCategory, similarName, KEYWORD_RULES } from './tricount.js';

const store = new Store();
const ui = {
  view: 'expenses',
  listArea: 'all',
  balArea: 'all',
  statArea: 'all',
  statPeriod: 'month0',
  statMode: 'total',
  search: null, // null = Suche zu, sonst Suchtext
  statTab: 'money', // Statistik: 'money' = Ausgaben, 'fuel' = Verbrauch
  push: null, // Push-Status dieses Geräts (wird beim ersten Anzeigen ermittelt)
};

// ---------- Hilfen ----------
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = new Map();
const fmt = (v, cur = 'EUR') => {
  if (!nf.has(cur)) { try { nf.set(cur, new Intl.NumberFormat('de-DE', { style: 'currency', currency: cur })); } catch { nf.set(cur, { format: (x) => x.toFixed(2) + ' ' + cur }); } }
  return nf.get(cur).format(v);
};
const fmtC = (c) => fmt(c / 100);
const numStr = (v, d = 2) => (Math.round(v * 10 ** d) / 10 ** d).toString().replace('.', ',');
const today = () => isoDate(new Date());
const fmtDay = (iso) => new Date(iso + 'T12:00').toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'long', year: iso.slice(0, 4) === today().slice(0, 4) ? undefined : 'numeric' });
const monthName = (ym) => new Date(ym + '-15T12:00').toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
const monthShort = (ym) => new Date(ym + '-15T12:00').toLocaleDateString('de-DE', { month: 'short' });

let toastT;
function toast(msg, isErr = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (isErr ? ' err' : '');
  clearTimeout(toastT);
  toastT = setTimeout(() => (t.className = ''), isErr ? 4500 : 2200);
}
const fail = (e) => { console.error(e); toast(e?.message || String(e), true); };

/** Abgeleitete Daten für die Anzeige. */
function ctx() {
  const d = store.data;
  const me = store.me;
  const areaById = new Map(d.areas.map((a) => [a.id, a]));
  const catById = new Map(d.categories.map((c) => [c.id, c]));
  const memById = new Map(d.members.map((m) => [m.id, m]));
  const visAreas = store.isAdmin ? d.areas : d.areas.filter((a) => me?.area_ids?.includes(a.id));
  const visAreaIds = new Set(visAreas.map((a) => a.id));
  const visCats = d.categories.filter((c) => visAreaIds.has(c.area_id));
  const areaOf = (e) => catById.get(e.category_id)?.area_id;
  const exps = d.expenses.filter((e) => visAreaIds.has(areaOf(e)));
  const maint = (d.maintenance || []).filter((w) => !w.area_id || visAreaIds.has(w.area_id));
  const t = today();
  return {
    d, me, areaById, catById, memById, visAreas, visAreaIds, visCats, areaOf, exps, maint,
    past: exps.filter((e) => e.date <= t),
    future: exps.filter((e) => e.date > t),
    name: (id) => (memById.get(id)?.name || 'Unbekannt') + (id === me?.id ? ' (ich)' : ''),
    areaMembers: (areaId) => d.members.filter((m) => (m.area_ids || []).includes(areaId)),
  };
}

// ---------- Start ----------
let authReadyDone;
const authReady = new Promise((r) => (authReadyDone = r));
async function boot() {
  const inv = location.hash.match(/invite=([a-f0-9]+)/);
  if (inv) { localStorage.setItem('hk-pending-invite', inv[1]); history.replaceState(null, '', location.pathname); }
  try {
    const { user } = await step('Verbindung wird hergestellt', store.init()).finally(() => authReadyDone());
    if (store.mode === 'cloud') {
      // Supabase-Aufrufe nie direkt im Auth-Callback (sonst kann sich supabase-js verklemmen) → per setTimeout entkoppeln
      store.adapter.onAuth((u) => setTimeout(() => { if (u && !store.hid) startOnce().catch(showStartError); if (!u) { starting = null; renderLogin(); } }, 0));
      if (!user) return renderLogin();
    }
    await startOnce();
  } catch (e) { showStartError(e); }
}

function showStartError(e) {
  console.error(e);
  $('#app').innerHTML = `<div class="center"><div style="max-width:380px"><p><b>Die App konnte nicht starten.</b></p><p class="muted">${esc(e?.message || e)}</p>
    <div class="row" style="justify-content:center"><button class="btn primary" onclick="location.reload()">Neu laden</button>${store.mode === 'cloud' ? '<button class="btn ghost" id="err-logout">Abmelden</button>' : ''}</div></div></div>`;
  const lo = $('#err-logout');
  if (lo) lo.onclick = () => store.adapter.logout().finally(() => location.reload());
}

// Ladeanzeige mit aktuellem Schritt; nach 20 s Fehlermeldung statt endlosem Laden
function step(label, promise) {
  if (!store.hid) $('#app').innerHTML = `<div class="center muted">${esc(label)} …</div>`;
  let t;
  const timeout = new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`Zeitüberschreitung bei: ${label}. Bitte Internetverbindung prüfen und neu laden.`)), 20000); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(t));
}

let starting = null;
const startOnce = () => (starting ||= start().finally(() => { if (!store.hid) starting = null; }));

async function start() {
  const code = localStorage.getItem('hk-pending-invite');
  if (code && store.mode === 'cloud') {
    try {
      const hid = await step('Einladung wird angenommen', store.adapter.claimInvite(code));
      localStorage.setItem('hk-last-household', hid);
      toast('Einladung angenommen 🎉');
    } catch (e) { fail(e); }
    localStorage.removeItem('hk-pending-invite');
  }
  const hs = await step('Haushalte werden geladen', store.refreshHouseholds());
  if (!hs.length) return renderOnboarding();
  const last = localStorage.getItem('hk-last-household');
  await step('Daten werden geladen', store.open(hs.some((h) => h.id === last) ? last : hs[0].id));
  notifyMaint();
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && store.hid) notifyMaint(); });

store.on(() => { try { render(); } catch (e) { showStartError(e); } });

// ---------- Anmeldung & erster Haushalt ----------
// Supabase-Fehlermeldungen verständlich machen
function authError(err) {
  const m = String(err?.message || err);
  if (/rate limit|too many|seconds/i.test(m)) return 'Zu viele E-Mails in kurzer Zeit (Supabase erlaubt nur wenige pro Stunde). Bitte später erneut versuchen oder mit Passwort anmelden.';
  if (/expired|invalid/i.test(m) && /token|otp|code/i.test(m)) return 'Der Code ist falsch oder abgelaufen. Bitte den neuesten Code aus der letzten E-Mail nehmen.';
  if (/invalid login credentials/i.test(m)) return 'E-Mail oder Passwort stimmt nicht.';
  if (/email not confirmed/i.test(m)) return 'Die E-Mail-Adresse ist noch nicht bestätigt.';
  if (/signups? not allowed|disabled/i.test(m)) return 'Neue Anmeldungen sind im Supabase-Projekt ausgeschaltet.';
  return m;
}

function renderLogin() {
  const mode = sessionStorage.getItem('hk-login-mode') || 'mail';
  $('#app').innerHTML = `
  <div class="shell"><div class="center"><div style="width:100%;max-width:380px" class="stack">
    <div style="font-size:48px">🧾</div>
    <h1 style="margin:0">Haushaltskasse</h1>
    ${localStorage.getItem('hk-pending-invite') ? '<p class="card">📨 Du wurdest eingeladen. Nach der Anmeldung bist du automatisch dabei.</p>' : ''}
    ${isIos() && !standalone() ? '<p class="card small" style="text-align:left">📲 <b>Tipp fürs iPhone:</b> In Safari meldet iOS dich nach einigen Tagen ab. Besser: Teilen → <b>„Zum Home-Bildschirm“</b>, die App von dort öffnen und dort einmal anmelden (mit Code oder Passwort, nicht über den Link in der Mail). Dann bleibst du angemeldet.</p>' : ''}
    <div class="seg"><button data-mode="mail" class="${mode === 'mail' ? 'on' : ''}">Code per E-Mail</button><button data-mode="pw" class="${mode === 'pw' ? 'on' : ''}">Mit Passwort</button></div>
    ${mode === 'mail' ? `
    <form id="login-form" class="stack">
      <input type="email" id="login-email" placeholder="deine@email.de" required autocomplete="email" value="${esc(localStorage.getItem('hk-email') || '')}">
      <button class="btn primary block">Code senden</button>
    </form>
    <form id="code-form" class="stack hidden">
      <p class="muted small" style="margin:0">E-Mail verschickt. Gib den Code aus der E-Mail hier ein. Bitte nicht auf den Link tippen: Der öffnet oft einen anderen Browser, und hier bist du dann nicht angemeldet.</p>
      <input id="login-code" inputmode="numeric" autocomplete="one-time-code" placeholder="Code" maxlength="10">
      <button class="btn primary block">Anmelden</button>
    </form>` : `
    <form id="pw-form" class="stack">
      <input type="email" id="pw-email" placeholder="deine@email.de" required autocomplete="email" value="${esc(localStorage.getItem('hk-email') || '')}">
      <input type="password" id="pw-pass" placeholder="Passwort" required autocomplete="current-password">
      <button class="btn primary block">Anmelden</button>
      <p class="muted small" style="margin:0">Ein Passwort legst du nach der ersten Anmeldung unter Einstellungen fest.</p>
    </form>`}
    <div class="err" id="login-err"></div>
  </div></div></div>`;
  const showErr = (err) => { console.error(err); $('#login-err').textContent = authError(err); };
  document.querySelectorAll('.seg [data-mode]').forEach((b) => (b.onclick = () => { sessionStorage.setItem('hk-login-mode', b.dataset.mode); renderLogin(); }));
  if (mode === 'pw') {
    $('#pw-form').onsubmit = async (e) => {
      e.preventDefault();
      $('#login-err').textContent = '';
      const email = $('#pw-email').value.trim();
      localStorage.setItem('hk-email', email);
      try { await store.adapter.loginPassword(email, $('#pw-pass').value); await startOnce(); } catch (err) { showErr(err); }
    };
    return;
  }
  $('#login-form').onsubmit = async (e) => {
    e.preventDefault();
    $('#login-err').textContent = '';
    const email = $('#login-email').value.trim();
    localStorage.setItem('hk-email', email);
    try { await store.adapter.sendLogin(email); $('#code-form').classList.remove('hidden'); $('#login-code').focus(); } catch (err) { showErr(err); }
  };
  $('#code-form').onsubmit = async (e) => {
    e.preventDefault();
    $('#login-err').textContent = '';
    try { await store.adapter.verifyCode(localStorage.getItem('hk-email'), $('#login-code').value.trim()); await startOnce(); } catch (err) { showErr(err); }
  };
}

function householdForm(first) {
  return `
  <form id="hh-form" class="stack">
    <div><label class="f">Name des Haushalts</label><input id="hh-name" value="${first ? 'Unser Haushalt' : ''}" required></div>
    <div><label class="f">Dein Name</label><input id="hh-me" value="${esc(store.me?.name || localStorage.getItem('hk-myname') || '')}" required placeholder="z. B. Marisa"></div>
    <label class="row small"><input type="checkbox" id="hh-defaults" checked> Beispiel-Bereiche anlegen (Allgemein, Camper, Vanlife)</label>
    <button class="btn primary block">Haushalt anlegen</button>
  </form>`;
}
async function submitHousehold(e) {
  e.preventDefault();
  const name = $('#hh-name').value.trim(), me = $('#hh-me').value.trim();
  if (!name || !me) return;
  localStorage.setItem('hk-myname', me);
  try { await store.createHousehold(name, me, $('#hh-defaults').checked); closeSheet(); ui.view = 'expenses'; render(); } catch (err) { fail(err); }
}
function renderOnboarding() {
  $('#app').innerHTML = `
  <div class="shell"><div class="center"><div style="width:100%;max-width:400px" class="stack">
    <div style="font-size:48px">🧾</div>
    <h1 style="margin:0">Willkommen!</h1>
    <p class="muted">Lege deinen Haushalt an. Andere Personen kannst du danach zu einzelnen Bereichen einladen.</p>
    ${store.mode === 'cloud' ? '<p class="muted small">Wurdest du eingeladen? Öffne einfach den Einladungslink.</p>' : ''}
    ${householdForm(true)}
    ${store.mode === 'local' ? '<p class="muted small">Hinweis: Ohne Sync-Einrichtung werden die Daten nur auf diesem Gerät gespeichert.</p>' : ''}
  </div></div></div>`;
  $('#hh-form').onsubmit = submitHousehold;
}

// ---------- Hauptansicht ----------
function render() {
  if (!store.hid) return;
  const c = ctx();
  const hasMaint = showMaintTab(c);
  const views = { expenses: viewExpenses, balances: viewBalances, stats: viewStats, settings: viewSettings, ...(hasMaint ? { maint: viewMaint } : {}) };
  const v = views[ui.view] ? ui.view : 'expenses';
  const dueCount = hasMaint && !store.missing('maintenance') ? maintData(c).due.length : 0;
  const scroll = window.scrollY;
  const tab = (id, ico, label, badge = 0) => `<button data-action="tab" data-v="${id}" class="${v === id ? 'on' : ''}"><span class="ico">${ico}${badge ? `<span class="badge">${badge}</span>` : ''}</span>${label}</button>`;
  $('#app').innerHTML = `
    <div class="shell">
      <header class="top">
        <h1>${esc(store.household?.name || 'Haushalt')}</h1>
        ${v === 'expenses' && ui.search === null ? '<button class="iconbtn" data-action="search-open" aria-label="Suchen" title="Suchen">🔍</button>' : ''}
        ${store.households.length > 1 ? `<select data-change="switch-household" style="width:auto;max-width:45%">${store.households.map((h) => `<option value="${h.id}" ${h.id === store.hid ? 'selected' : ''}>${esc(h.name)}</option>`).join('')}</select>` : ''}
      </header>
      ${views[v](c)}
    </div>
    ${(v === 'expenses' && ui.search === null) || v === 'balances' ? '<button class="fab" data-action="new-expense" aria-label="Ausgabe hinzufügen">+</button>' : ''}
    <nav class="tabs"><div class="inner">
      ${tab('expenses', '🧾', 'Ausgaben')}${tab('balances', '⚖️', 'Salden')}${tab('stats', '📊', 'Statistik')}${hasMaint ? tab('maint', '🔧', 'Wartung', dueCount) : ''}${tab('settings', '⚙️', 'Einstellungen')}
    </div></nav>`;
  window.scrollTo(0, scroll);
}

function areaChips(c, current, key) {
  if (c.visAreas.length < 2) return '';
  return `<div class="chips">
    <button class="chip ${current === 'all' ? 'on' : ''}" data-action="filter" data-k="${key}" data-v="all">Alle</button>
    ${c.visAreas.map((a) => `<button class="chip ${current === a.id ? 'on' : ''}" data-action="filter" data-k="${key}" data-v="${a.id}">${esc(a.emoji)} ${esc(a.name)}</button>`).join('')}
  </div>`;
}

function expenseItem(c, e) {
  const cat = c.catById.get(e.category_id);
  const shares = computeShares(e);
  const mine = shares.ok ? shares.shares[c.me?.id] || 0 : 0;
  const rec = e.recur ? `<span class="tag">🔁 ${recurLabel(e.recur)}</span>` : e.recur_parent ? '<span class="tag">🔁</span>' : '';
  const spread = Number(e.spread_months) > 1 ? `<span class="tag">📅 ${e.spread_months} Mon.</span>` : '';
  const foreign = e.currency !== 'EUR' ? `<div class="s">${fmt(Number(e.amount), e.currency)}</div>` : '';
  return `<button class="item" data-action="edit-expense" data-id="${e.id}">
    <span class="emo">${esc(cat?.emoji || '❔')}</span>
    <span class="grow"><div class="t">${esc(e.title || cat?.name || 'Ausgabe')}${rec}${spread}</div>
      <div class="s">${e.payer_id === c.me?.id ? 'Du hast' : esc(c.memById.get(e.payer_id)?.name || 'Unbekannt') + ' hat'} bezahlt${e.title ? ' · ' + esc(cat?.name || '') : ''}${e.liters != null ? ` · ${numStr(Number(e.liters))} l` : ''}${e.odometer != null ? ` · ${Number(e.odometer).toLocaleString('de-DE')} km` : ''}</div></span>
    <span class="amt">${fmt(Number(e.amount_eur))}${foreign}<div class="s">${mine ? 'mein Anteil ' + fmtC(mine) : ''}</div></span>
  </button>`;
}

function settlementItem(c, s) {
  return `<div class="item">
    <span class="emo">🤝</span>
    <span class="grow"><div class="t">${esc(c.memById.get(s.from_id)?.name || '?')} → ${esc(c.memById.get(s.to_id)?.name || '?')}</div>
      <div class="s">Geldtransfer${s.area_id ? ' · ' + esc(c.areaById.get(s.area_id)?.name || '') : ''}${s.note ? ' · ' + esc(s.note) : ''}</div></span>
    <span class="amt">${fmt(Number(s.amount_eur))}</span>
    <button class="iconbtn" data-action="del-settlement" data-id="${s.id}" data-confirm="Löschen?" title="Löschen">🗑️</button>
  </div>`;
}

function viewExpenses(c) {
  if (ui.search !== null) {
    return `<div class="row" style="margin:8px 0"><input id="search" type="search" placeholder="Ausgaben durchsuchen" value="${esc(ui.search)}" autocomplete="off" enterkeyhint="search">
      <button class="btn sm ghost" data-action="search-close">Fertig</button></div><div id="search-results">${searchResults(c)}</div>`;
  }
  const inArea = (e) => ui.listArea === 'all' || c.areaOf(e) === ui.listArea;
  const list = c.past.filter(inArea).sort((a, b) => b.date.localeCompare(a.date) || String(b.created_at || '').localeCompare(String(a.created_at || '')));
  const planned = c.future.filter(inArea).sort((a, b) => a.date.localeCompare(b.date));
  const sets = c.d.settlements.filter((s) => (ui.listArea === 'all' ? !s.area_id || c.visAreaIds.has(s.area_id) : s.area_id === ui.listArea));
  const all = [...list.map((e) => ({ e })), ...sets.map((s) => ({ s, date: s.date }))]
    .map((x) => ({ ...x, date: x.e ? x.e.date : x.date, at: String((x.e || x.s).created_at || '') }))
    .sort((a, b) => b.date.localeCompare(a.date) || b.at.localeCompare(a.at));
  const bal = computeBalances(c.d.members.map((m) => m.id), c.past, c.d.settlements.filter((s) => !s.area_id || c.visAreaIds.has(s.area_id)));
  const myBal = bal[c.me?.id] || 0;
  let html = `<button class="card item" data-action="tab" data-v="balances" style="padding:14px">
      <span class="grow"><div class="s">Mein Saldo</div><div class="big ${myBal > 0 ? 'pos' : myBal < 0 ? 'neg' : ''}">${myBal > 0 ? '+' : ''}${fmtC(myBal)}</div>
      <div class="s">${myBal > 0 ? 'Du bekommst Geld zurück' : myBal < 0 ? 'Du schuldest anderen Geld' : 'Alles ausgeglichen'}</div></span>
      <span class="muted">›</span></button>`;
  html += maintBanner(c);
  html += areaChips(c, ui.listArea, 'listArea');
  if (!all.length && !planned.length) {
    html += `<div class="card center" style="min-height:200px"><div><div style="font-size:40px">🪙</div><p>Noch keine Ausgaben.</p><button class="btn primary" data-action="new-expense">Erste Ausgabe eintragen</button></div></div>`;
    return html;
  }
  if (planned.length) {
    html += `<div class="day">Geplant</div><div class="card" style="padding:4px 14px">${planned.map((e) => expenseItem(c, e)).join('')}</div>`;
  }
  let lastMonth = null, lastDay = null, open = false;
  for (const x of all) {
    const e = x.e || x.s;
    const ym = x.date.slice(0, 7);
    if (ym !== lastMonth) {
      if (open) html += '</div>';
      const sum = list.filter((x) => x.date.startsWith(ym)).reduce((s, x) => s + toCents(x.amount_eur), 0);
      html += `<div class="day row" style="font-size:15px;color:var(--text)"><span class="grow">${monthName(ym)}</span><span class="muted small">${fmtC(sum)}</span></div>`;
      lastMonth = ym; lastDay = null; open = false;
    }
    if (x.date !== lastDay) {
      if (open) html += '</div>';
      html += `<div class="day">${fmtDay(x.date)}</div><div class="card" style="padding:4px 14px">`;
      lastDay = x.date; open = true;
    }
    html += x.e ? expenseItem(c, e) : settlementItem(c, e);
  }
  if (open) html += '</div>';
  return html;
}

// ---------- Salden ----------
function balanceData(c, areaId) {
  const exps = c.past.filter((e) => areaId === 'all' || c.areaOf(e) === areaId);
  const sets = c.d.settlements.filter((s) => (areaId === 'all' ? !s.area_id || c.visAreaIds.has(s.area_id) : s.area_id === areaId));
  const ids = areaId === 'all' ? c.d.members.map((m) => m.id) : c.areaMembers(areaId).map((m) => m.id);
  const bal = computeBalances(ids, exps, sets);
  return { bal, sets, transfers: suggestTransfers(bal) };
}

function viewBalances(c) {
  const { bal, sets, transfers } = balanceData(c, ui.balArea);
  const entries = Object.entries(bal).filter(([id, v]) => v !== 0 || c.memById.has(id));
  const max = Math.max(1, ...entries.map(([, v]) => Math.abs(v)));
  let html = areaChips(c, ui.balArea, 'balArea');
  html += `<div class="card"><h2>Salden${ui.balArea !== 'all' ? ' · ' + esc(c.areaById.get(ui.balArea)?.name) : ''}</h2>
    ${entries.map(([id, v]) => `<div class="balrow">
      <div style="width:34%" class="grow">${esc(c.name(id))}</div>
      <div class="center-bar"><div>${v < 0 ? `<div class="bar neg" style="width:${(Math.abs(v) / max) * 100}%"></div>` : ''}</div><div>${v > 0 ? `<div class="bar pos" style="width:${(v / max) * 100}%"></div>` : ''}</div></div>
      <div class="amt ${v > 0 ? 'pos' : v < 0 ? 'neg' : 'muted'}" style="width:92px">${v > 0 ? '+' : ''}${fmtC(v)}</div>
    </div>`).join('') || '<p class="muted">Keine Personen in diesem Bereich.</p>'}
    <p class="muted small" style="margin:10px 0 0">Plus = bekommt Geld · Minus = schuldet Geld</p></div>`;
  html += `<div class="card"><h2>So wird ausgeglichen</h2>
    ${transfers.length ? transfers.map((t) => `<div class="transfer">
      <div class="grow"><b>${esc(c.name(t.from))}</b> <span class="muted">zahlt an</span> <b>${esc(c.name(t.to))}</b><div class="big" style="font-size:20px">${fmtC(t.cents)}</div></div>
      <button class="btn sm primary" data-action="settle" data-from="${t.from}" data-to="${t.to}" data-cents="${t.cents}">Ausgleichen</button>
    </div>`).join('') : '<p class="muted">🎉 Alles ausgeglichen, niemand schuldet etwas.</p>'}
    <button class="btn sm ghost" style="margin-top:8px" data-action="settle">🤝 Geldtransfer eintragen</button>
  </div>`;
  const sorted = [...sets].sort((a, b) => b.date.localeCompare(a.date));
  if (sorted.length) {
    html += `<div class="card"><h2>Ausgleichszahlungen</h2><div class="list">${sorted.map((s) => `<div class="item">
      <span class="emo">🤝</span>
      <span class="grow"><div class="t">${esc(c.name(s.from_id))} → ${esc(c.name(s.to_id))}</div><div class="s">${fmtDay(s.date)}${s.area_id ? ' · ' + esc(c.areaById.get(s.area_id)?.name || '') : ''}${s.note ? ' · ' + esc(s.note) : ''}</div></span>
      <span class="amt">${fmt(Number(s.amount_eur))}</span>
      <button class="iconbtn" data-action="del-settlement" data-id="${s.id}" data-confirm="Löschen?" title="Löschen">🗑️</button>
    </div>`).join('')}</div></div>`;
  }
  return html;
}

// ---------- Statistik ----------
function periodRange(p) {
  const now = new Date();
  const ym = (d) => isoDate(d).slice(0, 7);
  if (p === 'all') return [null, null, 'Gesamt'];
  if (p === 'year0') return [`${now.getFullYear()}-01-01`, `${now.getFullYear()}-12-31`, String(now.getFullYear())];
  if (p === 'year1') return [`${now.getFullYear() - 1}-01-01`, `${now.getFullYear() - 1}-12-31`, String(now.getFullYear() - 1)];
  const m = p.startsWith('m:') ? p.slice(2) : ym(new Date(now.getFullYear(), now.getMonth() - Number(p.slice(5) || 0), 1));
  return [`${m}-01`, `${m}-31`, monthName(m)];
}

function statTabs(c) {
  if (!c.visCats.some(isFuelCategory)) return '';
  return `<div class="seg" style="margin-top:8px"><button data-action="stat-tab" data-v="money" class="${ui.statTab !== 'fuel' ? 'on' : ''}">📊 Ausgaben</button><button data-action="stat-tab" data-v="fuel" class="${ui.statTab === 'fuel' ? 'on' : ''}">⛽ Verbrauch</button></div>`;
}

function viewFuel(c) {
  let html = statTabs(c);
  const areas = c.visAreas.filter((a) => c.visCats.some((k) => k.area_id === a.id && isFuelCategory(k)));
  const n1 = (v) => (v === null ? '–' : numStr(v, 1).replace(/^(\d+)$/, '$1,0'));
  for (const a of areas) {
    const entries = c.exps.filter((e) => !e.recur && c.areaOf(e) === a.id && isFuelCategory(c.catById.get(e.category_id)));
    const segs = fuelSegments(entries);
    const sum = fuelSummary(segs);
    const withKm = entries.filter((e) => e.odometer != null).length;
    html += areas.length > 1 ? `<div class="day">${esc(a.emoji)} ${esc(a.name)}</div>` : '';
    if (!segs.length) {
      html += `<div class="card"><p style="margin:0">⛽ Für den Verbrauch braucht es mindestens zwei Tankungen mit Kilometerstand${withKm ? ' (eine ist schon da)' : ''}. Tankungen dazwischen ohne km-Stand werden mit ihren Litern mitgerechnet.</p>
        <p class="muted small" style="margin:8px 0 0">Am genauesten wird es, wenn du immer volltankst.</p></div>`;
      continue;
    }
    html += `<div class="card"><div class="row" style="align-items:flex-end"><span class="grow"><div class="s muted">Ø Verbrauch</div><div class="big">${n1(sum.per100)} <span style="font-size:16px">l/100 km</span></div></span></div>
      <div class="kpis"><div><b>${sum.cost100 === null ? '–' : fmt(sum.cost100)}</b><span>pro 100 km</span></div><div><b>${sum.perLiter === null ? '–' : fmt(sum.perLiter)}</b><span>pro Liter</span></div><div><b>${sum.km.toLocaleString('de-DE')} km</b><span>gemessen</span></div></div></div>`;
    const shown = segs.filter((x) => x.per100 !== null).slice(-12);
    if (shown.length > 1) {
      const max = Math.max(...shown.map((x) => x.per100));
      html += `<div class="card"><h2>Verbrauch je Strecke</h2><div class="months">${shown.map((x) => `<div class="m" title="${fmtDate(x.from)} – ${fmtDate(x.to)}: ${n1(x.per100)} l/100 km"><span class="lbl">${n1(x.per100)}</span><div class="col" style="height:${Math.max(4, (x.per100 / max) * 80)}%"></div><span class="lbl">${x.to.slice(8, 10)}.${x.to.slice(5, 7)}.</span></div>`).join('')}</div>
        <p class="muted small" style="margin:6px 0 0">l/100 km, beschriftet mit dem Datum der Tankung mit km-Stand</p></div>`;
    }
    html += `<div class="card"><h2>Strecken</h2>${[...segs].reverse().map((x) => `<div class="item"><span class="grow"><div class="t">${fmtDate(x.from)} – ${fmtDate(x.to)}</div>
      <div class="s">${x.km.toLocaleString('de-DE')} km · ${numStr(x.liters)} l${x.fills > 1 ? ` · ${x.fills} Tankungen` : ''}${x.cost100 !== null && !x.error ? ` · ${fmt(x.cost100 / 100)}/100 km` : ''}</div>
      ${x.error ? `<div class="s neg">⚠️ ${esc(x.error)}</div>` : ''}</span><span class="amt">${x.per100 === null ? '–' : n1(x.per100) + ' l'}</span></div>`).join('')}</div>`;
  }
  return html;
}

function viewStats(c) {
  if (ui.statTab === 'fuel' && c.visCats.some(isFuelCategory)) return viewFuel(c);
  const [from, to] = periodRange(ui.statPeriod);
  const meId = c.me?.id;
  const value = (e) => {
    if (ui.statMode === 'total') return toCents(e.amount_eur);
    const s = computeShares(e);
    return s.ok ? s.shares[meId] || 0 : 0;
  };
  const base = c.past.filter((e) => ui.statArea === 'all' || c.areaOf(e) === ui.statArea);
  // Ausgaben mit „auf n Monate verteilen“ zählen anteilig in jedem Monat
  const inRange = (ym) => (!from || ym >= from.slice(0, 7)) && (!to || ym <= to.slice(0, 7));
  const frac = (e) => spreadParts(e).reduce((s, [ym, f]) => s + (inRange(ym) ? f : 0), 0);
  const pv = (e) => value(e) * frac(e);
  const inPeriod = base.filter((e) => frac(e) > 0);
  const total = inPeriod.reduce((s, e) => s + pv(e), 0);

  const months = [...new Set(c.past.map((e) => e.date.slice(0, 7)))].sort().reverse();
  const opts = [['month0', 'Dieser Monat'], ['month1', 'Letzter Monat'], ['year0', 'Dieses Jahr'], ['year1', 'Letztes Jahr'], ['all', 'Gesamt'], ...months.map((m) => ['m:' + m, monthName(m)])];

  let html = statTabs(c) + `<div class="row" style="margin-top:8px">
      <select data-change="stat-period" class="grow">${opts.map(([k, l]) => `<option value="${k}" ${ui.statPeriod === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
      <div class="seg" style="flex:none">
        <button data-action="stat-mode" data-v="total" class="${ui.statMode === 'total' ? 'on' : ''}">Alle</button>
        <button data-action="stat-mode" data-v="mine" class="${ui.statMode === 'mine' ? 'on' : ''}">Mein Anteil</button>
      </div></div>`;
  html += areaChips(c, ui.statArea, 'statArea');
  html += `<div class="card"><div class="s muted">${ui.statMode === 'total' ? 'Ausgaben gesamt' : 'Mein Anteil'}</div><div class="big">${fmtC(total)}</div><div class="muted small">${inPeriod.length} Einträge</div></div>`;

  // Kuchendiagramm (Donut) + Legende. Größte 7 Anteile in festen Farben, der Rest als „Andere“ (grau).
  const bars = (rows, action) => {
    rows = rows.filter((r) => r.v > 0);
    const sum = rows.reduce((a, r) => a + r.v, 0);
    if (!sum) return '<p class="muted">Keine Ausgaben im Zeitraum.</p>';
    let shown = rows;
    if (rows.length > 8) {
      const rest = rows.slice(7);
      shown = [...rows.slice(0, 7), { id: null, emoji: '➕', label: `Andere (${rest.length})`, v: rest.reduce((a, r) => a + r.v, 0), other: true }];
    }
    const color = (r, i) => (r.other ? 'var(--s-other)' : `var(--s${i + 1})`);
    const R = 80, r0 = 50, C = 90;
    const pt = (a, rad) => `${(C + rad * Math.sin(a)).toFixed(2)} ${(C - rad * Math.cos(a)).toFixed(2)}`;
    let a0 = 0;
    const slices = shown.map((r, i) => {
      const f = r.v / sum;
      const pct = `${String(Math.round(f * 1000) / 10).replace('.', ',')} %`;
      const tip = `${r.label}: ${fmtC(r.v)} (${pct})`;
      if (f >= 0.9999) return `<g><title>${esc(tip)}</title><circle cx="${C}" cy="${C}" r="${(R + r0) / 2}" fill="none" stroke="${color(r, i)}" stroke-width="${R - r0}"/></g>`;
      const a1 = a0 + f * 2 * Math.PI, big = f > 0.5 ? 1 : 0;
      const d = `M ${pt(a0, R)} A ${R} ${R} 0 ${big} 1 ${pt(a1, R)} L ${pt(a1, r0)} A ${r0} ${r0} 0 ${big} 0 ${pt(a0, r0)} Z`;
      a0 = a1;
      return `<path d="${d}" fill="${color(r, i)}" stroke="var(--card)" stroke-width="2" stroke-linejoin="round" data-slice="${i}"><title>${esc(tip)}</title></path>`;
    }).join('');
    const legend = shown.map((r, i) => {
      const clickable = action && r.id;
      return `<${clickable ? 'button' : 'div'} class="pierow" ${clickable ? `data-action="${action}" data-v="${r.id}"` : ''} data-slice="${i}">
        <span class="dot" style="background:${color(r, i)}"></span><span class="pe">${esc(r.emoji)}</span><span class="pl">${esc(r.label)}</span>
        <span class="amt">${fmtC(r.v)} <span class="muted small">${Math.round((r.v / sum) * 100)} %</span></span></${clickable ? 'button' : 'div'}>`;
    }).join('');
    return `<div class="pie"><svg viewBox="0 0 180 180" role="img" aria-label="Kuchendiagramm">${slices}
      <text x="${C}" y="${C - 2}" text-anchor="middle" class="pie-sum">${esc(fmtC(sum).replace(/,\d\d\s?€/, ' €'))}</text>
      <text x="${C}" y="${C + 14}" text-anchor="middle" class="pie-sub">gesamt</text></svg>
      <div class="pielegend">${legend}</div></div>`;
  };

  if (ui.statArea === 'all' && c.visAreas.length > 1) {
    const rows = c.visAreas.map((a) => ({ id: a.id, emoji: a.emoji, label: a.name, v: inPeriod.filter((e) => c.areaOf(e) === a.id).reduce((s, e) => s + pv(e), 0) }))
      .filter((r) => r.v).sort((a, b) => b.v - a.v);
    html += `<div class="card"><h2>Nach Bereich</h2>${rows.length ? bars(rows, 'stat-area') : '<p class="muted">Keine Ausgaben im Zeitraum.</p>'}</div>`;
  }
  const catRows = c.visCats.filter((k) => ui.statArea === 'all' || k.area_id === ui.statArea)
    .map((k) => ({ id: k.id, emoji: k.emoji, label: k.name + (ui.statArea === 'all' && c.visAreas.length > 1 ? ` · ${c.areaById.get(k.area_id)?.name || ''}` : ''), v: inPeriod.filter((e) => e.category_id === k.id).reduce((s, e) => s + pv(e), 0) }))
    .filter((r) => r.v).sort((a, b) => b.v - a.v);
  html += `<div class="card"><h2>Nach Kategorie</h2>${catRows.length ? bars(catRows) : '<p class="muted">Keine Ausgaben im Zeitraum.</p>'}</div>`;

  if (ui.statMode === 'total') {
    const people = c.d.members.map((m) => {
      let paid = 0, share = 0;
      for (const e of inPeriod) { const f = frac(e); if (e.payer_id === m.id) paid += toCents(e.amount_eur) * f; const s = computeShares(e); if (s.ok) share += (s.shares[m.id] || 0) * f; }
      return { m, paid, share };
    }).filter((p) => p.paid || p.share);
    if (people.length) {
      html += `<div class="card"><h2>Nach Person</h2><div class="list">${people.map((p) => `<div class="item"><span class="grow"><div class="t">${esc(c.name(p.m.id))}</div><div class="s">bezahlt ${fmtC(p.paid)} · Anteil ${fmtC(p.share)}</div></span></div>`).join('')}</div></div>`;
    }
  }

  // Verlauf der letzten 12 Monate
  const now = new Date();
  const last12 = Array.from({ length: 12 }, (_, i) => isoDate(new Date(now.getFullYear(), now.getMonth() - 11 + i, 1)).slice(0, 7));
  const perMonth = last12.map((m) => base.reduce((s, e) => s + value(e) * spreadParts(e).reduce((t, [ym, f]) => t + (ym === m ? f : 0), 0), 0));
  const maxM = Math.max(1, ...perMonth);
  if (perMonth.some(Boolean)) {
    html += `<div class="card"><h2>Letzte 12 Monate</h2><div class="months">${last12.map((m, i) => `<button class="m" style="border:0;background:none;padding:0" data-action="stat-month" data-v="${m}" title="${monthName(m)}: ${fmtC(perMonth[i])}">
      <div class="col" style="height:${(perMonth[i] / maxM) * 100}%;${ui.statPeriod === 'm:' + m ? 'background:var(--primary)' : ''}"></div><span class="lbl">${monthShort(m)}</span></button>`).join('')}</div>
      <p class="muted small" style="margin:8px 0 0">Durchschnitt: ${fmtC(Math.round(perMonth.reduce((a, b) => a + b, 0) / Math.max(1, perMonth.filter(Boolean).length)))} pro Monat</p></div>`;
  }
  return html;
}

// ---------- Einstellungen ----------
function viewSettings(c) {
  const admin = store.isAdmin;
  const cloud = store.mode === 'cloud';
  const used = (mid) => c.d.expenses.some((e) => e.payer_id === mid || (e.splits && mid in e.splits)) || c.d.settlements.some((s) => s.from_id === mid || s.to_id === mid);
  let html = '';
  html += `<div class="card"><h2>Haushalt</h2><div class="stack">
    <div><label class="f">Name</label><input data-change="hh-name" value="${esc(store.household?.name)}" ${admin ? '' : 'disabled'}></div>
    ${!cloud ? `<div><label class="f">Ich bin</label><select data-change="set-me">${c.d.members.map((m) => `<option value="${m.id}" ${m.id === c.me?.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select>
      <p class="muted small" style="margin:4px 0 0">Wer auf diesem Gerät einträgt, ist automatisch der Zahler.</p></div>` : ''}
    <div class="row wrap"><button class="btn sm" data-action="new-household">+ Weiterer Haushalt</button>
    ${admin ? '<button class="btn sm danger" data-action="del-household" data-confirm="Wirklich alles löschen?">Haushalt löschen</button>' : cloud ? '<button class="btn sm danger" data-action="leave-household" data-confirm="Wirklich verlassen?">Haushalt verlassen</button>' : ''}</div>
  </div></div>`;

  // Personen
  html += `<div class="card"><h2>Personen</h2><p class="muted small" style="margin-top:-4px">Jede Person trägt die Kosten der angehakten Bereiche mit und wird dort automatisch in die Aufteilung genommen.</p>
  ${c.d.members.map((m) => `<div style="padding:10px 0;border-bottom:1px solid var(--line)">
      <div class="row">
        <input class="grow" data-change="member-name" data-id="${m.id}" value="${esc(m.name)}" ${admin ? '' : 'disabled'}>
        ${cloud && admin ? `<select data-change="member-role" data-id="${m.id}" style="width:auto"><option value="member" ${m.role !== 'admin' ? 'selected' : ''}>Mitglied</option><option value="admin" ${m.role === 'admin' ? 'selected' : ''}>Admin</option></select>` : ''}
        ${admin && !used(m.id) && m.id !== c.me?.id ? `<button class="iconbtn" data-action="del-member" data-id="${m.id}" data-confirm="Löschen?" title="Entfernen">🗑️</button>` : ''}
      </div>
      <div class="chips wrap" style="margin-top:6px">${c.d.areas.map((a) => `<button class="chip ${(m.area_ids || []).includes(a.id) ? 'on' : ''}" data-action="toggle-member-area" data-id="${m.id}" data-area="${a.id}" ${admin ? '' : 'disabled'}>${esc(a.emoji)} ${esc(a.name)}</button>`).join('')}</div>
      ${cloud ? (m.user_id ? '<div class="muted small">✅ verbunden</div>' : admin ? `<button class="btn sm" style="margin-top:6px" data-action="invite" data-id="${m.id}">📨 Einladungslink</button>` : '<div class="muted small">noch nicht verbunden</div>') : ''}
    </div>`).join('')}
  ${admin ? `<form class="row" id="add-member" style="margin-top:10px"><input class="grow" id="new-member" placeholder="Neue Person, z. B. Alex"><button class="btn">Hinzufügen</button></form>` : ''}
  </div>`;

  // Bereiche & Kategorien
  html += `<div class="card"><h2>Bereiche & Kategorien</h2>`;
  for (const a of c.visAreas) {
    const cats = c.d.categories.filter((k) => k.area_id === a.id);
    html += `<div style="border:1px solid var(--line);border-radius:12px;padding:10px;margin-bottom:10px">
      <div class="row">
        <button class="iconbtn" style="background:var(--primary-soft)" data-action="pick-emoji" data-table="areas" data-id="${a.id}" ${admin ? '' : 'disabled'}>${esc(a.emoji)}</button>
        <input class="grow" style="font-weight:600" data-change="area-name" data-id="${a.id}" value="${esc(a.name)}" ${admin ? '' : 'disabled'}>
        ${admin ? `<button class="iconbtn" data-action="del-area" data-id="${a.id}" data-confirm="Löschen?" title="Bereich löschen">🗑️</button>` : ''}
      </div>
      <div class="muted small" style="margin:4px 0 6px">${c.areaMembers(a.id).map((m) => esc(m.name)).join(', ') || 'Noch keine Personen'}</div>
      ${cats.map((k) => `<div class="row" style="margin-top:6px">
        <button class="iconbtn" data-action="pick-emoji" data-table="categories" data-id="${k.id}">${esc(k.emoji)}</button>
        <input class="grow" data-change="cat-name" data-id="${k.id}" value="${esc(k.name)}">
        <select data-change="cat-area" data-id="${k.id}" style="width:72px;flex:none;padding:6px" title="Bereich ändern">${c.visAreas.map((x) => `<option value="${x.id}" ${x.id === k.area_id ? 'selected' : ''}>${esc(x.emoji)} ${esc(x.name)}</option>`).join('')}</select>
        <button class="iconbtn" data-action="del-cat" data-id="${k.id}" data-confirm="Löschen?" title="Kategorie löschen">🗑️</button>
      </div>`).join('')}
      <button class="btn sm ghost" style="margin-top:8px" data-action="add-cat" data-area="${a.id}">+ Kategorie</button>
    </div>`;
  }
  if (admin) html += `<button class="btn sm" data-action="add-area">+ Neuer Bereich</button>`;
  html += `</div>`;

  // Daten
  html += `<div class="card"><h2>Daten</h2><div class="stack">
    <p class="small muted" style="margin:0">${cloud ? `☁️ Synchronisiert über alle Geräte. Angemeldet als ${esc(store.adapter.user?.email || '')}.` : '📱 Daten liegen nur auf diesem Gerät (kein Sync eingerichtet). Sichere sie ab und zu per Export.'}</p>
    <div class="row wrap">
      <button class="btn sm" data-action="tricount">📥 Tricount-Import (CSV)</button>
      <button class="btn sm" data-action="export">⬇️ Export (JSON)</button>
      <label class="btn sm" style="display:inline-flex;align-items:center">⬆️ Import<input type="file" accept="application/json,.json" data-change="import" hidden></label>
      ${cloud ? '<button class="btn sm" data-action="set-password">🔑 Passwort festlegen</button><button class="btn sm ghost" data-action="logout">Abmelden</button>' : ''}
    </div>
    <p class="small muted" style="margin:0">Wechselkurse: EZB über frankfurter.dev, für weitere Währungen open.er-api.com. Der Kurs wird beim Eintragen gespeichert.</p>
  </div></div>`;
  return html;
}

// ---------- Wartung ----------
const fmtDate = (iso) => (iso ? new Date(iso + 'T12:00').toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '');
const inDays = (days) => {
  if (days < 0) return `seit ${-days} ${-days === 1 ? 'Tag' : 'Tagen'} überfällig`;
  if (days === 0) return 'heute fällig';
  if (days <= 60) return `in ${days} ${days === 1 ? 'Tag' : 'Tagen'}`;
  const m = Math.round(days / 30.4);
  return m < 24 ? `in ${m} Monaten` : `in ${numStr(days / 365, 1)} Jahren`;
};
const STATE_LABEL = { overdue: 'überfällig', soon: 'bald fällig', ok: 'ok', open: 'offen' };
const monthsLabel = (n) => (n % 12 === 0 ? `${n / 12} ${n === 12 ? 'Jahr' : 'Jahre'}` : `${n} Monate`);

/** Bereich, zu dem neue Wartungen gehören: „Camper“, sonst der erste sichtbare Bereich. */
const maintArea = (c) => c.visAreas.find((a) => /camper|wohnmobil|van|bus|womo/i.test(a.name)) || c.visAreas[0];
const showMaintTab = (c) => c.maint.length > 0 || c.visAreas.some((a) => /camper|wohnmobil|van|bus|womo/i.test(a.name));

/** Wartungen inkl. automatisch erkannter Reparaturen mit Verteilzeitraum. */
function maintData(c) {
  const t = today();
  const linked = new Set(c.maint.flatMap((w) => (w.events || []).map((ev) => ev.expense_id).filter(Boolean)));
  const repairs = c.exps.filter((e) => !e.recur && isRepairCategory(c.catById.get(e.category_id)) && !linked.has(e.id))
    .sort((a, b) => b.date.localeCompare(a.date));
  // Reparatur mit Verteilzeitraum (z. B. Reifen auf 48 Monate) = eigenes Intervall, auch ohne Zuordnung
  const virtual = repairs.filter((e) => Number(e.spread_months) > 1).map((e) => {
    const cat = c.catById.get(e.category_id);
    return { id: 'auto-' + e.id, virtual: true, expense: e, name: e.title || cat?.name || 'Reparatur', emoji: cat?.emoji || '🛠️', interval_months: Number(e.spread_months), area_id: c.areaOf(e),
      events: [{ id: 'auto', date: e.date, due: addMonths(e.date, Number(e.spread_months)), expense_id: e.id, kind: 'expense' }] };
  });
  const items = [...c.maint, ...virtual].map((w) => ({ ...w, st: maintStatus(w, t) }));
  const order = { overdue: 0, soon: 1, ok: 2, open: 3 };
  items.sort((a, b) => order[a.st.state] - order[b.st.state] || String(a.st.due || '').localeCompare(String(b.st.due || '')) || (a.sort ?? 0) - (b.sort ?? 0));
  return { items, loose: repairs.filter((e) => !(Number(e.spread_months) > 1)), due: items.filter((w) => w.st.state === 'overdue' || w.st.state === 'soon') };
}

function maintRow(w) {
  const st = w.st;
  const sub = st.state === 'open' ? `alle ${monthsLabel(Number(w.interval_months))}` : `fällig ${fmtDate(st.due)} · ${inDays(st.days)}`;
  return `<button class="item" data-action="maint-open" data-id="${w.id}">
    <span class="emo">${esc(w.emoji || '🔧')}</span>
    <span class="grow"><div class="t">${esc(w.name)}${w.virtual ? '<span class="tag">aus Ausgaben</span>' : ''}</div><div class="s">${sub}</div></span>
    <span class="pill ${st.state}">${STATE_LABEL[st.state]}</span></button>`;
}

function viewMaint(c) {
  if (store.missing('maintenance')) {
    return `<div class="card stack"><h2>Wartung</h2><p>Für die Wartungsintervalle braucht die Datenbank ein kleines Update.</p>
      <p class="small">Supabase → <b>SQL Editor</b> → <b>New query</b>: den Inhalt von <a href="https://github.com/SalamanderCreator/Haushaltskasse/blob/main/supabase/update-wartung.sql" target="_blank" rel="noopener">supabase/update-wartung.sql</a> einfügen und <b>Run</b>. Danach die App neu laden.</p></div>`;
  }
  const { items, loose, due } = maintData(c);
  let html = '';
  const perm = 'Notification' in window ? Notification.permission : 'unsupported';
  const cloud = store.mode === 'cloud';
  html += `<div class="row wrap" style="margin:8px 0">
    <button class="btn sm primary" data-action="maint-new">＋ Neu</button>
    ${items.some((w) => w.st.due) ? '<button class="btn sm" data-action="maint-ics">📅 In Kalender</button>' : ''}
    ${!cloud && perm === 'default' ? '<button class="btn sm" data-action="maint-notify">🔔 Erinnerungen erlauben</button>' : ''}
  </div>`;
  if (cloud) html += pushCard();
  if (!c.maint.length) {
    html += `<div class="card stack"><p style="margin:0">Hier stehen TÜV, Reifen, Gasprüfung und andere Fristen. Einen Monat vor Ablauf erinnert dich die App.</p>
      <button class="btn primary block" data-action="maint-presets">Typische Intervalle eintragen</button></div>`;
  }
  const sec = (title, list) => (list.length ? `<div class="day">${title}</div><div class="card" style="padding:4px 14px">${list.map(maintRow).join('')}</div>` : '');
  html += sec('Fällig', due);
  html += sec('Im Plan', items.filter((w) => w.st.state === 'ok'));
  html += sec('Datum fehlt', items.filter((w) => w.st.state === 'open'));
  if (loose.length) {
    html += `<div class="day">Reparaturen ohne Intervall</div><div class="card" style="padding:4px 14px">${loose.slice(0, 15).map((e) => {
      const cat = c.catById.get(e.category_id);
      return `<button class="item" data-action="maint-loose" data-id="${e.id}"><span class="emo">${esc(cat?.emoji || '🛠️')}</span>
        <span class="grow"><div class="t">${esc(e.title || cat?.name || 'Reparatur')}</div><div class="s">${fmtDate(e.date)} · antippen zum Zuordnen</div></span>
        <span class="amt">${fmt(Number(e.amount_eur))}</span></button>`;
    }).join('')}</div>`;
  }
  if (c.maint.length) html += `<p class="center muted small" style="min-height:0;padding:8px"><button class="btn sm ghost" data-action="maint-presets">Weitere typische Intervalle …</button></p>`;
  if (perm === 'denied' && !cloud) html += '<p class="muted small">Benachrichtigungen sind für diese App im Browser blockiert. Die Erinnerung erscheint dann nur hier und unter „Ausgaben“. Tipp: „📅 In Kalender“ erinnert auch ohne App.</p>';
  return html;
}

function maintBanner(c) {
  if (store.missing('maintenance') || !c.maint.length) return '';
  const { due } = maintData(c);
  if (!due.length) return '';
  return `<button class="card item warnbox" data-action="tab" data-v="maint" style="padding:12px 14px">
    <span class="emo">🔧</span><span class="grow"><div class="t">${due.length === 1 ? 'Wartung fällig' : `${due.length} Wartungen fällig`}</div>
    <div class="s">${due.slice(0, 3).map((w) => `${esc(w.name)} ${fmtDate(w.st.due)}`).join(' · ')}</div></span><span class="muted">›</span></button>`;
}

/** Systembenachrichtigung einmal je Wartung und Fälligkeit (wenn erlaubt). */
async function notifyMaint() {
  try {
    if (!('Notification' in window) || Notification.permission !== 'granted' || store.missing('maintenance')) return;
    const c = ctx();
    const { due } = maintData(c);
    const seen = new Set(JSON.parse(localStorage.getItem('hk-maint-notified') || '[]'));
    const reg = await navigator.serviceWorker?.getRegistration?.();
    for (const w of due) {
      const key = `${w.virtual ? w.expense.id : w.id}|${w.st.due}`;
      if (seen.has(key)) continue;
      const title = `${w.emoji || '🔧'} ${w.name}`;
      const body = w.st.state === 'overdue' ? `War fällig am ${fmtDate(w.st.due)}.` : `Läuft am ${fmtDate(w.st.due)} ab (${inDays(w.st.days)}).`;
      if (reg?.showNotification) await reg.showNotification(title, { body, tag: key, icon: 'icon-192.png' }); else new Notification(title, { body, tag: key });
      seen.add(key);
    }
    localStorage.setItem('hk-maint-notified', JSON.stringify([...seen].slice(-200)));
  } catch (e) { console.warn('Benachrichtigung:', e); }
}

// ---------- Push-Erinnerungen (auch bei geschlossener App) ----------
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const standalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
async function refreshPushState() {
  let s = 'unsupported';
  try {
    if (pushSupported()) {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      s = Notification.permission === 'denied' ? 'denied' : sub ? 'on' : 'off';
    }
  } catch { /* egal */ }
  if (s !== ui.push) { ui.push = s; if (ui.view === 'maint') render(); }
}
function pushCard() {
  const s = ui.push;
  if (!s) { refreshPushState(); return ''; }
  const head = '<div class="row"><span class="emo">🔔</span><span class="grow"><div class="t" style="font-weight:600">Push-Erinnerung</div>';
  if (s === 'on') return `<div class="card">${head}<div class="small muted">Aktiv auf diesem Gerät ✓ · kommt 1 Monat vor Ablauf, auch wenn die App zu ist</div></span></div>
    <div class="row wrap" style="margin-top:8px"><button class="btn sm" data-action="push-test">Test senden</button><button class="btn sm ghost" data-action="push-off">Ausschalten</button></div></div>`;
  if (s === 'off') return `<div class="card">${head}<div class="small muted">Erinnert dich 1 Monat vor Ablauf, auch wenn die App geschlossen ist.</div></span></div>
    <button class="btn sm primary" data-action="push-on" style="margin-top:8px">Auf diesem Gerät einschalten</button></div>`;
  if (s === 'denied') return `<div class="card">${head}<div class="small muted">Benachrichtigungen sind für diese App blockiert. In den Einstellungen des Handys bzw. Browsers für diese Seite erlauben, dann neu laden.</div></span></div></div>`;
  return `<div class="card">${head}<div class="small muted">${isIos() ? 'Am iPhone geht das nur in der installierten App: in Safari Teilen → „Zum Home-Bildschirm“, dann die App von dort öffnen.' : 'Dieser Browser kann keine Push-Nachrichten empfangen. Tipp: „📅 In Kalender“.'}</div></span></div></div>`;
}
const b64ToBytes = (b) => { const s = atob((b + '='.repeat((4 - (b.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(s, (ch) => ch.charCodeAt(0)); };
async function pushOn() {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') { await refreshPushState(); throw new Error('Ohne Erlaubnis für Benachrichtigungen geht es nicht.'); }
  const key = await store.adapter.pushKey();
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    try { sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) }); } catch (err) {
      throw new Error(`Das Gerät hat die Anmeldung für Push-Nachrichten abgelehnt. Benachrichtigungen für diese App erlauben und erneut versuchen. (${err.message})`);
    }
  }
  const j = sub.toJSON();
  await store.adapter.savePushSub(j.endpoint, j.keys.p256dh, j.keys.auth);
  ui.push = 'on'; render();
  toast('Push-Erinnerung eingeschaltet ✓');
}
async function pushOff() {
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (sub) { await store.adapter.deletePushSub(sub.endpoint).catch(() => {}); await sub.unsubscribe(); }
  ui.push = 'off'; render();
  toast('Ausgeschaltet');
}
async function pushTest() {
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) throw new Error('Auf diesem Gerät ist Push nicht eingeschaltet.');
  const r = await store.adapter.pushTest(sub.endpoint);
  if (r?.ok) toast('Test geschickt – kommt gleich an'); else throw new Error(r?.error || 'Test fehlgeschlagen');
}

function findMaint(id) {
  const c = ctx();
  return maintData(c).items.find((w) => w.id === id) || null;
}

/** Automatisch erkannte Reparatur als echte Wartung speichern. */
async function materializeMaint(w) {
  if (!w.virtual) return w;
  const row = await store.save('maintenance', { name: w.name, emoji: w.emoji, interval_months: w.interval_months, area_id: w.area_id, note: null,
    events: [{ id: uid(), date: w.expense.date, due: addMonths(w.expense.date, w.interval_months), expense_id: w.expense.id, kind: 'expense' }], sort: store.data.maintenance.length });
  return row;
}

function openMaintItem(id) {
  const c = ctx();
  const w = id ? findMaint(id) : null;
  if (id && !w) return;
  const area = w ? c.areaById.get(w.area_id) || maintArea(c) : maintArea(c);
  const draft = { name: w?.name || '', emoji: w?.emoji || '🔧', interval: Number(w?.interval_months) || 12, area_id: area?.id || null, note: w?.note || '' };
  const st = w?.st;
  const events = w ? [...(w.events || [])].sort((a, b) => b.date.localeCompare(a.date)) : [];
  const evRow = (ev) => {
    const exp = ev.expense_id ? c.d.expenses.find((x) => x.id === ev.expense_id) : null;
    const what = exp ? `🧾 ${esc(exp.title || c.catById.get(exp.category_id)?.name || 'Ausgabe')} · ${fmt(Number(exp.amount_eur))}` : ev.expense_id ? '🧾 Ausgabe gelöscht' : ev.kind === 'extend' ? '🔍 geprüft, verlängert' : '✅ erledigt';
    return `<div class="item"><span class="grow"><div class="t" style="font-weight:500">${fmtDate(ev.date)} · ${what}</div><div class="s">gültig bis ${fmtDate(ev.due)}${ev.note ? ' · ' + esc(ev.note) : ''}</div></span>
      ${w.virtual ? '' : `<button type="button" class="iconbtn" data-del-ev="${ev.id}" data-confirm="Löschen?" title="Eintrag löschen">🗑️</button>`}</div>`;
  };
  const body = `
  ${w ? `<div class="card" style="margin:0 0 12px"><div class="row"><span class="grow"><div class="small muted">${st.state === 'open' ? 'Noch kein Datum' : 'Fällig am'}</div><div class="big" style="font-size:24px">${st.due ? fmtDate(st.due) : '–'}</div>
      <div class="small muted">${st.due ? inDays(st.days) + ' · Erinnerung ab ' + fmtDate(remindDate(st.due)) : 'Trage ein, wann es zuletzt gemacht wurde, oder ordne eine Ausgabe zu.'}</div></span><span class="pill ${st.state}">${STATE_LABEL[st.state]}</span></div>
    <div class="row wrap" style="margin-top:10px">
      <button type="button" class="btn sm primary" id="w-done">✅ Erledigt / verlängern</button>
      <button type="button" class="btn sm" id="w-assign">🧾 Ausgabe zuordnen</button>
      ${st.due ? '<button type="button" class="btn sm" id="w-ics">📅 Kalender</button>' : ''}
    </div></div>` : ''}
  <form id="w-form" class="stack" autocomplete="off">
    <div class="row"><button type="button" class="emo" id="w-emoji" style="border:0;font-size:26px;width:48px;height:48px">${esc(draft.emoji)}</button>
      <div class="grow"><label class="f">Name</label><input id="w-name" value="${esc(draft.name)}" placeholder="z. B. Reifen" required></div></div>
    <div class="row">
      <div class="grow"><label class="f">Intervall</label><div class="row"><input id="w-int" type="number" min="1" max="240" value="${draft.interval}" style="width:90px"><span class="muted">Monate</span></div></div>
      ${c.visAreas.length > 1 ? `<div class="grow"><label class="f">Bereich</label><select id="w-area">${c.visAreas.map((a) => `<option value="${a.id}" ${a.id === draft.area_id ? 'selected' : ''}>${esc(a.emoji)} ${esc(a.name)}</option>`).join('')}</select></div>` : ''}
    </div>
    ${w ? '' : `<div><label class="f">Zuletzt erledigt am (optional, z. B. letzter TÜV)</label><input type="date" id="w-last"></div>`}
    <div><label class="f">Notiz</label><textarea id="w-note" rows="2" style="width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:var(--bg)">${esc(draft.note)}</textarea></div>
    <div class="err" id="w-err"></div>
    <button class="btn primary block">Speichern</button>
  </form>
  ${events.length ? `<div class="day">Verlauf</div><div>${events.map(evRow).join('')}</div>` : ''}
  ${w && !w.virtual ? '<button type="button" class="btn danger block" id="w-del" data-confirm="Wirklich löschen?" style="margin-top:16px">Wartung löschen</button>' : ''}`;

  openSheet(w ? w.name : 'Neue Wartung', body, (el) => {
    const q = (s) => el.querySelector(s);
    q('#w-emoji').onclick = () => {
      const keep = { ...draft, name: q('#w-name').value, interval: Number(q('#w-int').value) || draft.interval, note: q('#w-note').value };
      emojiPicker(draft.emoji, async (emoji) => {
        if (w && !w.virtual) { await store.save('maintenance', { ...c.maint.find((x) => x.id === w.id), emoji }).catch(fail); setTimeout(() => openMaintItem(w.id)); }
        else { Object.assign(draft, keep, { emoji }); setTimeout(() => openMaintItem(id)); }
      });
    };
    const getW = async () => (w.virtual ? materializeMaint(w) : w);
    if (q('#w-done')) q('#w-done').onclick = async () => openMaintDone((await getW()).id);
    if (q('#w-assign')) q('#w-assign').onclick = async () => openMaintAssign((await getW()).id);
    if (q('#w-ics')) q('#w-ics').onclick = () => downloadIcs([{ ...w, due: st.due }], w.name);
    el.querySelectorAll('[data-del-ev]').forEach((b) => armConfirm(b, async () => {
      const row = c.maint.find((x) => x.id === w.id);
      await store.save('maintenance', { ...row, events: (row.events || []).filter((ev) => ev.id !== b.dataset.delEv) }).catch(fail);
      openMaintItem(w.id);
    }));
    if (q('#w-del')) armConfirm(q('#w-del'), async () => { closeSheet(); await store.remove('maintenance', w.id).catch(fail); toast('Gelöscht'); });
    q('#w-form').onsubmit = async (ev) => {
      ev.preventDefault();
      const name = q('#w-name').value.trim();
      const interval = Math.round(Number(q('#w-int').value));
      if (!name) return (q('#w-err').textContent = 'Bitte einen Namen eingeben.');
      if (!(interval >= 1 && interval <= 240)) return (q('#w-err').textContent = 'Intervall: 1 bis 240 Monate.');
      const base = w ? (w.virtual ? await materializeMaint(w) : c.maint.find((x) => x.id === w.id)) : { events: [], sort: store.data.maintenance.length };
      const events = [...(base.events || [])];
      const last = q('#w-last')?.value;
      if (last) events.push({ id: uid(), date: last, due: addMonths(last, interval), kind: 'done' });
      try {
        const row = await store.save('maintenance', { ...base, name, emoji: draft.emoji, interval_months: interval, area_id: q('#w-area')?.value || draft.area_id, note: q('#w-note').value.trim() || null, events });
        if (w) openMaintItem(row.id); else closeSheet();
        toast(w ? 'Gespeichert' : 'Angelegt ✓');
      } catch (err) { fail(err); }
    };
  }, { save: true });
}

/** Erledigt (neues Intervall ab Datum) oder geprüft (Frist verlängern). */
function openMaintDone(id) {
  const w = findMaint(id);
  if (!w) return;
  const interval = Number(w.interval_months) || 12;
  let kind = 'done';
  const body = `<form id="d-form" class="stack">
    <div class="seg" id="d-kind"><button type="button" data-k="done" class="on">Erledigt / erneuert</button><button type="button" data-k="extend">Geprüft, verlängern</button></div>
    <p class="muted small" id="d-hint" style="margin:6px 0 0"></p>
    <div><label class="f">Datum</label><input type="date" id="d-date" value="${today()}" required></div>
    <div><label class="f">Gültig bis</label><input type="date" id="d-due" required>
      <div class="chips wrap" id="d-quick" style="margin-top:6px"></div></div>
    <div><label class="f">Notiz (optional)</label><input id="d-note" placeholder="z. B. Profil 5 mm, DOT 2321"></div>
    <button class="btn primary block">Speichern</button></form>`;
  openSheet(`${w.emoji || '🔧'} ${w.name}`, body, (el) => {
    const q = (s) => el.querySelector(s);
    const sync = (resetDue = true) => {
      el.querySelectorAll('#d-kind button').forEach((b) => b.classList.toggle('on', b.dataset.k === kind));
      const from = kind === 'extend' && w.st.due && w.st.due > q('#d-date').value ? w.st.due : q('#d-date').value;
      q('#d-hint').textContent = kind === 'done'
        ? `Neues Intervall (${monthsLabel(interval)}) ab dem Datum, z. B. nach dem TÜV oder neuen Reifen.`
        : `Die Frist wird verlängert${w.st.due ? `, ausgehend von ${fmtDate(from)}` : ''}, z. B. wenn du die Reifen geprüft hast.`;
      const opts = kind === 'done' ? [interval] : [3, 6, 12, 24];
      q('#d-quick').innerHTML = opts.map((n) => `<button type="button" class="chip" data-m="${n}">+${monthsLabel(n)}</button>`).join('');
      el.querySelectorAll('[data-m]').forEach((b) => (b.onclick = () => { q('#d-due').value = addMonths(from, Number(b.dataset.m)); }));
      if (resetDue) q('#d-due').value = addMonths(from, kind === 'done' ? interval : 12);
    };
    q('#d-kind').onclick = (ev) => { const b = ev.target.closest('[data-k]'); if (b) { kind = b.dataset.k; sync(); } };
    q('#d-date').onchange = () => sync();
    sync();
    q('#d-form').onsubmit = async (ev) => {
      ev.preventDefault();
      const row = store.data.maintenance.find((x) => x.id === id);
      const evt = { id: uid(), date: q('#d-date').value, due: q('#d-due').value, kind, note: q('#d-note').value.trim() || undefined };
      try { await store.save('maintenance', { ...row, events: [...(row.events || []), evt] }); toast('Eingetragen ✓'); openMaintItem(id); } catch (err) { fail(err); }
    };
  });
}

/** Ausgabe einer Wartung zuordnen (auch für spätere Intervalle). */
function openMaintAssign(id, preselect = null) {
  const c = ctx();
  const w = findMaint(id);
  if (!w) return;
  const linkedHere = new Set((w.events || []).map((ev) => ev.expense_id));
  const linkedAny = new Set(c.maint.flatMap((x) => (x.events || []).map((ev) => ev.expense_id)));
  const cands = c.exps.filter((e) => !e.recur && !linkedHere.has(e.id))
    .map((e) => ({ e, score: (isRepairCategory(c.catById.get(e.category_id)) ? 2 : 0) + (c.areaOf(e) === w.area_id ? 1 : 0) - (linkedAny.has(e.id) ? 3 : 0) }))
    .sort((a, b) => b.score - a.score || b.e.date.localeCompare(a.e.date));
  let sel = preselect;
  const rowHtml = ({ e }) => {
    const cat = c.catById.get(e.category_id);
    return `<button type="button" class="item ${sel === e.id ? 'sel' : ''}" data-pick="${e.id}"><span class="emo">${esc(cat?.emoji || '❔')}</span>
      <span class="grow"><div class="t">${esc(e.title || cat?.name || 'Ausgabe')}</div><div class="s">${fmtDate(e.date)} · ${esc(cat?.name || '')}${linkedAny.has(e.id) ? ' · schon zugeordnet' : ''}</div></span>
      <span class="amt">${fmt(Number(e.amount_eur))}</span></button>`;
  };
  const body = `<div class="stack">
    <input id="a-q" placeholder="🔍 Ausgabe suchen (Name, Betrag, Datum)" autocomplete="off">
    <div id="a-list" class="card" style="padding:4px 14px;margin:0;max-height:45vh;overflow:auto"></div>
    <div id="a-confirm" class="card hidden stack" style="margin:0">
      <div><label class="f">Gültig bis</label><input type="date" id="a-due"></div>
      <p class="muted small" id="a-hint" style="margin:0"></p>
      <button class="btn primary block" id="a-ok">Zuordnen</button>
    </div></div>`;
  openSheet(`${w.emoji || '🔧'} Ausgabe zuordnen`, body, (el) => {
    const q = (s) => el.querySelector(s);
    const draw = () => {
      const terms = q('#a-q').value.toLowerCase().split(/\s+/).filter(Boolean);
      const list = cands.filter(({ e }) => !terms.length || terms.every((t) => searchText(c, e).includes(t))).slice(0, 60);
      q('#a-list').innerHTML = list.map(rowHtml).join('') || '<p class="muted small">Keine passende Ausgabe.</p>';
    };
    const choose = (eid) => {
      sel = eid;
      const e = c.d.expenses.find((x) => x.id === eid);
      const months = expenseMonths(e, w.interval_months);
      q('#a-due').value = addMonths(e.date, months);
      q('#a-hint').textContent = Number(e.spread_months) > 1 ? `Laufzeit aus dem Verteilzeitraum der Ausgabe (${monthsLabel(months)}).` : `Laufzeit = Intervall der Wartung (${monthsLabel(months)}).`;
      q('#a-confirm').classList.remove('hidden');
      draw();
      q('#a-confirm').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    };
    q('#a-q').oninput = draw;
    q('#a-list').onclick = (ev) => { const b = ev.target.closest('[data-pick]'); if (b) choose(b.dataset.pick); };
    draw();
    if (preselect) choose(preselect);
    q('#a-ok').onclick = async () => {
      const e = c.d.expenses.find((x) => x.id === sel);
      const row = store.data.maintenance.find((x) => x.id === id);
      try {
        // von einer anderen Wartung lösen, falls dort zugeordnet
        for (const other of store.data.maintenance.filter((x) => x.id !== id && (x.events || []).some((ev) => ev.expense_id === sel))) {
          await store.save('maintenance', { ...other, events: other.events.filter((ev) => ev.expense_id !== sel) });
        }
        await store.save('maintenance', { ...row, events: [...(row.events || []), { id: uid(), date: e.date, due: q('#a-due').value, expense_id: e.id, kind: 'expense' }] });
        toast('Zugeordnet ✓');
        openMaintItem(id);
      } catch (err) { fail(err); }
    };
  });
}

/** Reparatur ohne Intervall: einer Wartung zuordnen oder neue anlegen. */
function openLooseRepair(expId) {
  const c = ctx();
  const e = c.d.expenses.find((x) => x.id === expId);
  if (!e) return;
  const cat = c.catById.get(e.category_id);
  const body = `<div class="stack">
    <p style="margin:0">${esc(e.title || cat?.name || 'Reparatur')} · ${fmtDate(e.date)} · <b>${fmt(Number(e.amount_eur))}</b></p>
    ${c.maint.length ? `<div><label class="f">Zu welcher Wartung gehört das?</label><div class="card" style="padding:4px 14px;margin:0">${c.maint.map((w) => `<button type="button" class="item" data-to="${w.id}"><span class="emo">${esc(w.emoji || '🔧')}</span><span class="grow"><div class="t">${esc(w.name)}</div></span><span class="muted">›</span></button>`).join('')}</div></div>` : ''}
    <button type="button" class="btn block" id="l-new">＋ Als neue Wartung anlegen</button>
    <button type="button" class="btn ghost block" id="l-edit">Ausgabe öffnen</button></div>`;
  openSheet('Reparatur zuordnen', body, (el) => {
    el.querySelectorAll('[data-to]').forEach((b) => (b.onclick = () => openMaintAssign(b.dataset.to, expId)));
    el.querySelector('#l-edit').onclick = () => openExpense(expId);
    el.querySelector('#l-new').onclick = async () => {
      const months = expenseMonths(e, 12);
      try {
        const row = await store.save('maintenance', { name: e.title || cat?.name || 'Reparatur', emoji: cat?.emoji || '🛠️', interval_months: months, area_id: c.areaOf(e), note: null,
          events: [{ id: uid(), date: e.date, due: addMonths(e.date, months), expense_id: e.id, kind: 'expense' }], sort: store.data.maintenance.length });
        openMaintItem(row.id);
      } catch (err) { fail(err); }
    };
  });
}

function openMaintPresets() {
  const c = ctx();
  const have = new Set(c.maint.map((w) => w.name.toLowerCase()));
  const list = MAINT_PRESETS.filter((p) => !have.has(p.name.toLowerCase()));
  if (!list.length) return toast('Alle typischen Intervalle sind schon eingetragen.');
  const area = maintArea(c);
  const body = `<form id="p-form" class="stack">
    <p class="muted small" style="margin:0">Typische Fristen am Camper, die beim Service oder TÜV nicht ohnehin geprüft werden. Intervall und Datum kannst du danach je Eintrag anpassen.</p>
    <div>${list.map((p, i) => `<label class="split-row" style="align-items:flex-start"><input type="checkbox" data-i="${i}" checked style="margin-top:3px">
      <span class="grow"><b>${p.emoji} ${esc(p.name)}</b> · alle ${monthsLabel(p.months)}<div class="muted small">${esc(p.note)}</div></span></label>`).join('')}</div>
    <p class="muted small" style="margin:0">Bereich: ${esc(area?.emoji || '')} ${esc(area?.name || '')}</p>
    <button class="btn primary block">Eintragen</button></form>`;
  openSheet('Typische Intervalle', body, (el) => {
    el.querySelector('#p-form').onsubmit = async (ev) => {
      ev.preventDefault();
      const chosen = [...el.querySelectorAll('[data-i]:checked')].map((b) => list[Number(b.dataset.i)]);
      let s = store.data.maintenance.length;
      try {
        for (const p of chosen) await store.save('maintenance', { name: p.name, emoji: p.emoji, interval_months: p.months, note: p.note, area_id: area?.id || null, events: [], sort: s++ });
        closeSheet();
        toast(`${chosen.length} Intervalle eingetragen – jetzt jeweils das letzte Datum ergänzen`);
      } catch (err) { fail(err); }
    };
  });
}

function downloadIcs(items, name = 'Wartung') {
  const blob = new Blob([icsFor(items)], { type: 'text/calendar' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${name.replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'Wartung'}.ics`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- Suche ----------
function searchText(c, e) {
  const cat = c.catById.get(e.category_id);
  const area = c.areaById.get(cat?.area_id);
  const a = Number(e.amount), eur = Number(e.amount_eur);
  return [e.title, cat?.name, area?.name, c.memById.get(e.payer_id)?.name, e.currency, numStr(a), a.toFixed(2).replace('.', ','), a.toFixed(2), numStr(eur), eur.toFixed(2).replace('.', ','),
    fmtDate(e.date), e.date, monthName(e.date.slice(0, 7))].filter(Boolean).join(' ').toLowerCase();
}
function settlementText(c, s) {
  const eur = Number(s.amount_eur);
  return ['geldtransfer', 'transfer', c.memById.get(s.from_id)?.name, c.memById.get(s.to_id)?.name, s.note, c.areaById.get(s.area_id)?.name, numStr(eur), eur.toFixed(2).replace('.', ','), fmtDate(s.date), monthName(s.date.slice(0, 7))].filter(Boolean).join(' ').toLowerCase();
}
function searchResults(c) {
  const terms = (ui.search || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return '<p class="muted small center" style="min-height:120px">Suche nach Name, Kategorie, Bereich, Person, Betrag oder Datum.</p>';
  const hit = (txt) => terms.every((t) => txt.includes(t));
  const exps = c.exps.filter((e) => hit(searchText(c, e))).map((e) => ({ e, date: e.date }));
  const sets = c.d.settlements.filter((s) => (!s.area_id || c.visAreaIds.has(s.area_id)) && hit(settlementText(c, s))).map((s) => ({ s, date: s.date }));
  const all = [...exps, ...sets].sort((a, b) => b.date.localeCompare(a.date));
  if (!all.length) return '<p class="muted center" style="min-height:120px">Nichts gefunden.</p>';
  const sum = exps.reduce((s, x) => s + toCents(x.e.amount_eur), 0);
  let html = `<p class="muted small" style="margin:8px 4px">${exps.length} ${exps.length === 1 ? 'Ausgabe' : 'Ausgaben'} · zusammen ${fmtC(sum)}${sets.length ? ` · ${sets.length} Transfer${sets.length === 1 ? '' : 's'}` : ''}</p>`;
  let lastDay = null;
  for (const x of all.slice(0, 200)) {
    if (x.date !== lastDay) { if (lastDay) html += '</div>'; html += `<div class="day">${fmtDay(x.date)}</div><div class="card" style="padding:4px 14px">`; lastDay = x.date; }
    html += x.e ? expenseItem(c, x.e) : settlementItem(c, x.s);
  }
  return html + '</div>' + (all.length > 200 ? '<p class="muted small">Nur die ersten 200 Treffer.</p>' : '');
}

// ---------- Sheets ----------
// ---------- Zurück-Taste: Sheet schließen → zurück zu „Ausgaben“ → App verlassen ----------
function navTo(v) {
  if (v === ui.view) { window.scrollTo(0, 0); return; }
  if (v === 'expenses') {
    if (history.state?.v) { history.back(); return; } // popstate setzt die Ansicht
  } else if (history.state?.v) history.replaceState({ v }, '');
  else history.pushState({ v }, '');
  ui.view = v;
  window.scrollTo(0, 0);
  render();
}
window.addEventListener('popstate', () => {
  if ($('#sheet-root').innerHTML) closeSheet(true);
  const v = history.state?.v || 'expenses';
  if (v !== ui.view) { ui.view = v; window.scrollTo(0, 0); render(); }
});

function openSheet(title, body, onMount, opts = {}) {
  const already = Boolean($('#sheet-root').innerHTML);
  $('#sheet-root').innerHTML = `<div class="backdrop" data-action="close-sheet-bg"><div class="sheet" role="dialog" aria-label="${esc(title)}">
    <div class="head"><h3>${esc(title)}</h3>${opts.save ? '<button class="btn sm primary" id="sheet-save">Speichern</button>' : ''}<button class="iconbtn" data-action="close-sheet" aria-label="Schließen">✕</button></div>
    <div class="sheet-body">${body}</div></div></div>`;
  document.body.style.overflow = 'hidden';
  if (!already) history.pushState({ ...(history.state || {}), sheet: true }, '');
  const sheet = $('#sheet-root .sheet');
  if (opts.save) sheet.querySelector('#sheet-save').onclick = () => sheet.querySelector('.sheet-body form')?.requestSubmit();
  onMount?.(sheet);
}
function closeSheet(fromHistory = false) {
  if (!$('#sheet-root').innerHTML) return;
  $('#sheet-root').innerHTML = '';
  document.body.style.overflow = '';
  if (!fromHistory && history.state?.sheet) history.back();
}

const EMOJIS = '🛒🍎🥖🧀☕🍺🍷🍽️🍕🏠🔑💡🔥💧📶📱💻🔌🔋🛋️🛏️🪑🧺🧽🧴🪥💊🩺🏋️🚴🧘⚽🎾🏊🎬🎮🎵📚🎁👕👟✂️🐶🐱🌱🚐🚌🚗⛽🅿️🛣️🛠️🔧🪚🔩🧰🪛🏕️⛺🗺️🧭🚿🚻🌊⛰️🏖️✈️🚆⛴️🏨🎫🧾💳🏦📦🧸👶🎓🏥💼🎉❤️⭐'.match(/\p{Extended_Pictographic}(️)?(‍\p{Extended_Pictographic}️?)*/gu);

function emojiPicker(current, onPick) {
  openSheet('Symbol wählen', `
    <div class="row" style="margin-bottom:12px"><input id="emoji-own" placeholder="Eigenes Emoji eingeben" value="${esc(current)}" class="grow"><button class="btn primary" id="emoji-ok">OK</button></div>
    <div class="emojigrid">${EMOJIS.map((e) => `<button data-emoji="${e}">${e}</button>`).join('')}</div>`, (el) => {
    el.querySelectorAll('[data-emoji]').forEach((b) => (b.onclick = () => { onPick(b.dataset.emoji); closeSheet(); }));
    el.querySelector('#emoji-ok').onclick = () => { const v = el.querySelector('#emoji-own').value.trim(); if (v) { onPick(v); closeSheet(); } };
  });
}

// ---------- Ausgabe erfassen / bearbeiten ----------
const RECUR_PRESETS = [
  ['none', 'Einmalig', null],
  ['m1', 'Monatlich', { every: 1, unit: 'month' }],
  ['w4', 'Alle 4 Wochen', { every: 4, unit: 'week' }],
  ['w1', 'Wöchentlich', { every: 1, unit: 'week' }],
  ['w2', 'Alle 2 Wochen', { every: 2, unit: 'week' }],
  ['m3', 'Vierteljährlich', { every: 3, unit: 'month' }],
  ['y1', 'Jährlich', { every: 1, unit: 'year' }],
  ['custom', 'Eigener Turnus …', null],
];
const presetOf = (r) => (!r ? 'none' : RECUR_PRESETS.find(([, , p]) => p && p.every === Number(r.every) && p.unit === r.unit)?.[0] || 'custom');

// Zuletzt gewählte Fremdwährung 24 Stunden lang vorschlagen (praktisch auf Reisen), danach wieder Euro
function lastCurrency() {
  try { const v = JSON.parse(localStorage.getItem('hk-last-cur')); if (v && Date.now() - v.at < 24 * 3600 * 1000) return v.cur; } catch { /* egal */ }
  return 'EUR';
}

function openExpense(id) {
  const c = ctx();
  const e = id ? c.d.expenses.find((x) => x.id === id) : null;
  if (id && !e) return;
  const lastCat = localStorage.getItem('hk-last-cat');
  const draft = e ? {
    id: e.id, amount: numStr(Number(e.amount)), currency: e.currency, rate: Number(e.rate), rateInfo: '',
    category_id: e.category_id, title: e.title || '', payer_id: e.payer_id, date: e.date,
    split_mode: e.split_mode, participants: new Set(Object.keys(e.splits || {})),
    values: Object.fromEntries(Object.entries(e.splits || {}).filter(([, v]) => v !== null && v !== '').map(([k, v]) => [k, numStr(Number(v), 4)])),
    touched: true, recur: e.recur ? { ...e.recur } : null, recur_parent: e.recur_parent, spread: Number(e.spread_months) || 1, hadSpread: e.spread_months != null,
    liters: e.liters != null ? numStr(Number(e.liters)) : '', odometer: e.odometer != null ? String(e.odometer) : '', hadFuel: e.liters != null || e.odometer != null,
  } : {
    amount: '', currency: lastCurrency(), rate: 1, rateInfo: '',
    category_id: c.visCats.some((k) => k.id === lastCat) ? lastCat : null, title: '', payer_id: c.me?.id, date: today(),
    split_mode: 'equal', participants: new Set(), values: {}, touched: false, recur: null, spread: 1, hadSpread: false, liters: '', odometer: '', hadFuel: false,
  };
  if (!e && draft.category_id) draft.participants = new Set(c.areaMembers(c.catById.get(draft.category_id).area_id).map((m) => m.id));
  const parent = e?.recur_parent ? c.d.expenses.find((x) => x.id === e.recur_parent) : null;
  const origMaint = e ? c.maint.find((w) => (w.events || []).some((ev) => ev.expense_id === e.id))?.id || '' : '';
  draft.maint = origMaint;
  const maintSel = c.maint.length && !store.missing('maintenance');

  // zuletzt am häufigsten genutzte Kategorien: Häufigkeit in den letzten 40 Einträgen, bei Gleichstand die zuletzt benutzte zuerst
  const recent = [...c.exps].filter((x) => !x.recur_parent).sort((a, b) => b.date.localeCompare(a.date) || String(b.created_at || '').localeCompare(String(a.created_at || ''))).slice(0, 40);
  const useCount = new Map(), lastUse = new Map();
  recent.forEach((x, i) => { useCount.set(x.category_id, (useCount.get(x.category_id) || 0) + 1); if (!lastUse.has(x.category_id)) lastUse.set(x.category_id, i); });
  const topCats = c.visCats.filter((k) => useCount.get(k.id)).sort((a, b) => useCount.get(b.id) - useCount.get(a.id) || lastUse.get(a.id) - lastUse.get(b.id)).slice(0, 5);

  const catGrid = () => c.visAreas.map((a) => {
    const cats = c.visCats.filter((k) => k.area_id === a.id);
    if (!cats.length) return '';
    return `${c.visAreas.length > 1 ? `<div class="areahead">${esc(a.emoji)} ${esc(a.name)}</div>` : ''}<div class="catgrid">${cats.map((k) => `<button type="button" class="cat ${k.id === draft.category_id ? 'on' : ''}" data-cat="${k.id}"><span class="e">${esc(k.emoji)}</span>${esc(k.name)}</button>`).join('')}</div>`;
  }).join('') || '<p class="muted">Lege zuerst unter Einstellungen eine Kategorie an.</p>';

  const body = `
  <form id="exp-form" class="stack" autocomplete="off">
    ${parent ? `<div class="card small" style="margin:0">🔁 Teil der Wiederholung „${esc(parent.title || c.catById.get(parent.category_id)?.name || '')}“ (${recurLabel(parent.recur)}). Änderungen gelten nur für diesen Termin. <button type="button" class="btn sm" data-open="${parent.id}">Vorlage bearbeiten</button></div>` : ''}
    <div>
      <div class="amount-row">
        <input id="x-amount" inputmode="decimal" placeholder="0,00" value="${esc(draft.amount)}" aria-label="Betrag" required>
        <select id="x-cur" aria-label="Währung">${CURRENCIES.map(([k, n]) => `<option value="${k}" ${k === draft.currency ? 'selected' : ''} title="${esc(n)}">${k}</option>`).join('')}</select>
      </div>
      <div class="conv" id="x-conv"></div>
      <div id="x-fx-warn" class="warn hidden"></div>
      <div id="x-rate-box" class="ratebox hidden small">
        <span class="muted">Kurs: 1 <span id="x-cur-l"></span> =</span><span class="row"><input id="x-rate" inputmode="decimal"><span class="muted">€</span></span>
        <span class="muted">oder Euro gesamt:</span><span class="row"><input id="x-eur" inputmode="decimal"><span class="muted">€</span></span></div>
    </div>
    <div id="x-fuel-box" class="hidden">
      <div class="row">
        <div class="grow"><label class="f">Liter</label><input id="x-liters" inputmode="decimal" placeholder="z. B. 52,4" value="${esc(draft.liters)}"></div>
        <div class="grow"><label class="f">Kilometerstand</label><input id="x-odo" inputmode="numeric" placeholder="optional" value="${esc(draft.odometer)}"></div>
      </div>
      <p class="muted small" id="x-fuel-hint" style="margin:4px 0 0"></p>
    </div>
    ${topCats.length ? `<div><div class="topcats">${topCats.map((k) => { const a = c.areaById.get(k.area_id); return `<button type="button" class="topcat ${k.id === draft.category_id ? 'on' : ''}" data-cat="${k.id}" title="${esc(k.name)}"><span class="e">${esc(k.emoji)}</span><span class="a">${esc(a?.emoji || '')} ${esc(a?.name || '')}</span></button>`; }).join('')}</div></div>` : ''}
    <div><label class="f">Alle Kategorien</label><div id="x-cats">${catGrid()}</div></div>
    <div id="x-title-box"><label class="f">Name (optional)</label><input id="x-title" value="${esc(draft.title)}" placeholder="z. B. Wocheneinkauf"></div>
    <div class="row">
      <div class="grow"><label class="f">Bezahlt von</label><select id="x-payer"></select></div>
      <div style="width:44%"><label class="f">Datum</label><input type="date" id="x-date" value="${draft.date}" required></div>
    </div>
    ${parent ? '' : `<div><label class="f">Wiederholung</label>
      <select id="x-recur">${RECUR_PRESETS.map(([k, l]) => `<option value="${k}" ${presetOf(draft.recur) === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <div id="x-recur-custom" class="row ${presetOf(draft.recur) === 'custom' ? '' : 'hidden'}" style="margin-top:6px"><span>alle</span><input id="x-every" type="number" min="1" style="width:80px" value="${draft.recur?.every || 1}">
        <select id="x-unit" style="width:auto">${[['day', 'Tage'], ['week', 'Wochen'], ['month', 'Monate'], ['year', 'Jahre']].map(([k, l]) => `<option value="${k}" ${draft.recur?.unit === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div id="x-recur-until" class="row ${draft.recur ? '' : 'hidden'}" style="margin-top:6px"><span class="muted small" style="white-space:nowrap">Endet am (optional)</span><input type="date" id="x-until" value="${draft.recur?.until || ''}"></div>
      <p id="x-recur-hint" class="muted small ${draft.recur ? '' : 'hidden'}" style="margin:6px 0 0">Ab dem Datum wird die Ausgabe automatisch zu jedem Termin mit denselben Einstellungen eingetragen (bei Fremdwährung zum dann aktuellen Kurs).</p>
    </div>`}
    <div><label class="f">In der Statistik verteilen</label>
      <select id="x-spread">${[[1, 'Nicht verteilen (nur im Buchungsmonat)'], [3, 'Auf 3 Monate'], [6, 'Auf 6 Monate'], [12, 'Auf 12 Monate (1 Jahr)'], [24, 'Auf 24 Monate (2 Jahre)'], [36, 'Auf 36 Monate (3 Jahre)'], [48, 'Auf 48 Monate (4 Jahre)']].map(([n, l]) => `<option value="${n}" ${draft.spread === n ? 'selected' : ''}>${l}</option>`).join('')}${[1, 3, 6, 12, 24, 36, 48].includes(draft.spread) ? '' : `<option value="${draft.spread}" selected>Auf ${draft.spread} Monate</option>`}</select>
      <p class="muted small" style="margin:4px 0 0">Z. B. Versicherung: In der Monatsstatistik zählt dann jeden Monat ein Teil. Für den Saldo zählt der volle Betrag sofort.</p>
    </div>
    ${maintSel ? `<div><label class="f">🔧 Wartung (optional)</label><select id="x-maint"><option value="">– keine –</option>${c.maint.map((w) => `<option value="${w.id}" ${w.id === draft.maint ? 'selected' : ''}>${esc(w.emoji || '🔧')} ${esc(w.name)}</option>`).join('')}</select>
      <p class="muted small" style="margin:4px 0 0">Gilt dann als erledigt, gültig für den Verteilzeitraum (sonst das Intervall der Wartung).</p></div>` : ''}
    <div>
      <label class="f">Aufteilung</label>
      <div class="seg" id="x-mode">
        <button type="button" data-mode="equal">Gleich</button><button type="button" data-mode="percent">Prozent</button><button type="button" data-mode="amount">Betrag</button>
      </div>
      <p class="muted small" id="x-mode-hint" style="margin:6px 0"></p>
      <div id="x-split"></div>
      <div class="err" id="x-err"></div>
    </div>
    <button class="btn primary block" id="x-save">Speichern</button>
    ${e ? '' : '<button type="button" class="btn sm ghost" id="x-transfer" style="align-self:center">🤝 Stattdessen Geldtransfer eintragen</button>'}
    ${e ? `<button type="button" class="btn danger block" id="x-del" data-confirm="Wirklich löschen?">Löschen</button>` : ''}
  </form>`;

  openSheet(e ? 'Ausgabe bearbeiten' : 'Neue Ausgabe', body, (el) => {
    const q = (s) => el.querySelector(s);
    const eligible = () => {
      const cat = c.catById.get(draft.category_id);
      const inArea = cat ? c.areaMembers(cat.area_id) : [];
      const extra = c.d.members.filter((m) => !inArea.includes(m) && (draft.participants.has(m.id) || m.id === draft.payer_id));
      return [...inArea, ...extra];
    };
    const build = () => {
      const amount = parseNum(draft.amount);
      const rate = draft.currency === 'EUR' ? 1 : draft.rate;
      const splits = {};
      for (const id of draft.participants) {
        const v = draft.values[id];
        splits[id] = draft.split_mode === 'equal' || v === undefined || v === '' ? null : parseNum(v);
      }
      return { amount, rate, amount_eur: Math.round((amount || 0) * rate * 100) / 100, split_mode: draft.split_mode, splits };
    };
    const renderPayer = () => {
      const opts = eligible();
      if (!opts.some((m) => m.id === draft.payer_id) && c.memById.has(draft.payer_id)) opts.push(c.memById.get(draft.payer_id));
      q('#x-payer').innerHTML = (opts.length ? opts : c.d.members).map((m) => `<option value="${m.id}" ${m.id === draft.payer_id ? 'selected' : ''}>${esc(c.name(m.id))}</option>`).join('');
    };
    const renderSplit = () => {
      el.querySelectorAll('#x-mode button').forEach((b) => b.classList.toggle('on', b.dataset.mode === draft.split_mode));
      q('#x-mode-hint').textContent = {
        equal: 'Alle angehakten Personen zahlen gleich viel.',
        percent: 'Prozent für einzelne Personen eintragen, der Rest wird auf die leeren Felder verteilt.',
        amount: `Betrag (${draft.currency}) für einzelne Personen eintragen, der Rest wird auf die leeren Felder verteilt.`,
      }[draft.split_mode];
      const people = eligible();
      q('#x-split').innerHTML = people.length ? people.map((m) => `<div class="split-row">
        <label><input type="checkbox" data-p="${m.id}" ${draft.participants.has(m.id) ? 'checked' : ''}><span class="grow" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(c.name(m.id))}</span></label>
        ${draft.split_mode === 'equal' ? '' : `<input class="val" inputmode="decimal" data-v="${m.id}" value="${esc(draft.values[m.id] ?? '')}" ${draft.participants.has(m.id) ? '' : 'disabled'}>`}
        <span class="share" data-s="${m.id}"></span></div>`).join('') : '<p class="muted small">Wähle eine Kategorie.</p>';
      el.querySelectorAll('[data-p]').forEach((cb) => (cb.onchange = () => {
        draft.touched = true;
        if (cb.checked) draft.participants.add(cb.dataset.p); else { draft.participants.delete(cb.dataset.p); delete draft.values[cb.dataset.p]; }
        renderSplit();
      }));
      el.querySelectorAll('[data-v]').forEach((inp) => (inp.oninput = () => { draft.values[inp.dataset.v] = inp.value; update(); }));
      update();
    };
    const update = () => {
      const x = build();
      const conv = q('#x-conv');
      q('#x-rate-box').classList.toggle('hidden', draft.currency === 'EUR');
      q('#x-cur-l').textContent = draft.currency;
      if (draft.currency !== 'EUR') {
        conv.textContent = (x.amount && x.rate ? `≈ ${fmt(x.amount_eur)} · ` : '') + (draft.rateInfo || '');
        if (document.activeElement !== q('#x-rate')) q('#x-rate').value = draft.rate ? numStr(draft.rate, 6) : '';
        if (document.activeElement !== q('#x-eur')) q('#x-eur').value = x.amount && x.rate ? numStr(x.amount_eur) : '';
      } else conv.textContent = '';
      // Warnung, wenn kein (aktueller) Kurs geladen werden konnte
      const warn = draft.currency === 'EUR' ? '' : draft.fxState === 'fail' && !(draft.rate > 0)
        ? `⚠️ <b>Umrechnung in Euro nicht möglich</b> (${esc(draft.fxError || 'kein Kurs')}). Bitte unten den Kurs oder den Euro-Betrag (z. B. vom Kontoauszug) eintragen. <button type="button" class="btn sm ghost" id="x-fx-retry">Erneut versuchen</button>`
        : draft.fxState === 'stale' ? `⚠️ Kein aktueller Kurs erreichbar, es wird der zuletzt geladene verwendet. Bitte prüfen. <button type="button" class="btn sm ghost" id="x-fx-retry">Erneut versuchen</button>` : '';
      const wb = q('#x-fx-warn');
      if (wb.dataset.html !== warn) { wb.dataset.html = warn; wb.innerHTML = warn; wb.classList.toggle('hidden', !warn); const r = wb.querySelector('#x-fx-retry'); if (r) r.onclick = () => { getRateFresh(); }; }
      q('#x-rate').classList.toggle('needs', draft.currency !== 'EUR' && !(draft.rate > 0));
      const res = x.amount ? computeShares(x) : { ok: false, shares: {} };
      for (const m of c.d.members) {
        const s = q(`[data-s="${m.id}"]`);
        if (!s) continue;
        const cents = draft.participants.has(m.id) ? res.shares[m.id] : undefined;
        s.textContent = cents !== undefined && x.amount ? fmtC(cents) : '';
        const v = q(`[data-v="${m.id}"]`);
        if (v && cents !== undefined && x.amount) {
          v.placeholder = draft.split_mode === 'percent' ? numStr((cents / toCents(x.amount_eur)) * 100, 1) + ' %' : numStr(cents / 100 / x.rate);
        } else if (v) v.placeholder = draft.split_mode === 'percent' ? '%' : draft.currency;
      }
      q('#x-err').textContent = x.amount && !res.ok ? res.error : '';
      return { x, res };
    };
    const loadRate = async () => {
      draft.fxState = null;
      if (draft.currency === 'EUR') { draft.rate = 1; draft.rateInfo = ''; return update(); }
      const cur = draft.currency;
      draft.rateInfo = 'Kurs wird geladen …'; update();
      try {
        const r = await getRate(cur);
        if (cur !== draft.currency) return;
        draft.rate = r.rate;
        draft.fxState = r.stale ? 'stale' : null;
        draft.rateInfo = `Kurs ${r.source}${r.date ? ' vom ' + r.date : ''}${r.stale ? ' (älter, offline)' : ''}`;
      } catch (err) {
        if (cur !== draft.currency) return;
        draft.rate = 0; draft.rateInfo = ''; draft.fxState = 'fail'; draft.fxError = /offline|verfügbar/i.test(err.message) ? 'offline oder Kursdienst nicht erreichbar' : err.message;
        setTimeout(() => q('#x-rate')?.focus(), 50);
      }
      update();
    };
    const getRateFresh = () => { try { const k = 'hk-fx-cache-v1'; const cc = JSON.parse(localStorage.getItem(k) || '{}'); delete cc[draft.currency]; localStorage.setItem(k, JSON.stringify(cc)); } catch { /* egal */ } loadRate(); };

    renderPayer(); renderSplit();
    if (!e && draft.currency !== 'EUR') loadRate();
    if (e && e.currency !== 'EUR') { draft.rateInfo = 'gespeicherter Kurs'; update(); }
    if (!e) setTimeout(() => q('#x-amount').focus(), 50);

    q('#x-amount').oninput = (ev) => { draft.amount = ev.target.value; update(); };
    q('#x-cur').onchange = (ev) => { draft.currency = ev.target.value; localStorage.setItem('hk-last-cur', JSON.stringify({ cur: draft.currency, at: Date.now() })); renderSplit(); loadRate(); };
    q('#x-rate').oninput = (ev) => { const r = parseNum(ev.target.value); if (r > 0) { draft.rate = r; draft.fxState = null; draft.rateInfo = 'eigener Kurs'; update(); } };
    q('#x-eur').oninput = (ev) => {
      const eur = parseNum(ev.target.value), amt = parseNum(draft.amount);
      if (eur > 0 && amt) { draft.rate = Math.abs(eur / amt); draft.fxState = null; draft.rateInfo = 'Kurs aus Euro-Betrag'; update(); }
      else if (eur > 0) q('#x-err').textContent = 'Bitte zuerst den Betrag in Fremdwährung eingeben.';
    };
    q('#x-title').oninput = (ev) => (draft.title = ev.target.value);
    // Tanken: Liter und Kilometerstand statt Name
    const isFuel = () => isFuelCategory(c.catById.get(draft.category_id));
    const fuelEntries = () => c.d.expenses.filter((x) => x.id !== draft.id && c.catById.get(x.category_id)?.area_id === c.catById.get(draft.category_id)?.area_id && isFuelCategory(c.catById.get(x.category_id)));
    const syncFuel = () => {
      const f = isFuel();
      q('#x-fuel-box').classList.toggle('hidden', !f);
      q('#x-title-box').classList.toggle('hidden', f && !draft.title);
      if (!f) return;
      const prev = lastOdometer(fuelEntries().filter((x) => x.date <= (draft.date || today())));
      const km = parseInt(String(draft.odometer).replace(/\D/g, ''), 10);
      let hint = prev ? `Letzter Kilometerstand: ${Number(prev.odometer).toLocaleString('de-DE')} km am ${fmtDate(prev.date)}.` : 'Noch kein Kilometerstand eingetragen. Ab dem ersten wird der Verbrauch berechnet.';
      if (prev && km > 0) {
        if (km <= Number(prev.odometer)) hint += ' ⚠️ Der neue Stand ist nicht größer.';
        else {
          const me = { id: draft.id || 'neu', date: draft.date || today(), created_at: '~', liters: parseNum(draft.liters) || null, odometer: km, amount_eur: 0 };
          const seg = fuelSegments([...fuelEntries(), me]).find((x) => x.kmTo === km && x.to === me.date);
          if (seg) hint += ` Seitdem ${seg.km.toLocaleString('de-DE')} km${seg.per100 ? ` · ≈ ${numStr(seg.per100, 1)} l/100 km` : ''}.`;
        }
      }
      q('#x-fuel-hint').textContent = hint + ' Ohne km-Stand werden die Liter bis zum nächsten km-Stand mitgerechnet.';
    };
    q('#x-liters').oninput = (ev) => { draft.liters = ev.target.value; syncFuel(); };
    q('#x-odo').oninput = (ev) => { draft.odometer = ev.target.value; syncFuel(); };
    q('#x-date').addEventListener('change', () => setTimeout(syncFuel));
    syncFuel();
    q('#x-date').onchange = (ev) => (draft.date = ev.target.value);
    q('#x-spread').onchange = (ev) => (draft.spread = Number(ev.target.value) || 1);
    q('#x-payer').onchange = (ev) => { draft.payer_id = ev.target.value; };
    if (q('#x-maint')) q('#x-maint').onchange = (ev) => { draft.maint = ev.target.value; };
    q('#exp-form').addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-cat]');
      if (!b) return;
      draft.category_id = b.dataset.cat;
      el.querySelectorAll('[data-cat]').forEach((x) => x.classList.toggle('on', x.dataset.cat === b.dataset.cat));
      if (!draft.touched) draft.participants = new Set(c.areaMembers(c.catById.get(draft.category_id).area_id).map((m) => m.id));
      renderPayer(); renderSplit(); syncFuel();
    });
    q('#x-mode').onclick = (ev) => { const b = ev.target.closest('[data-mode]'); if (!b) return; draft.split_mode = b.dataset.mode; draft.values = {}; renderSplit(); };
    if (q('#x-transfer')) q('#x-transfer').onclick = () => openSettle(null, null, 0);
    const pOpen = el.querySelector('[data-open]');
    if (pOpen) pOpen.onclick = () => openExpense(pOpen.dataset.open);
    if (q('#x-recur')) {
      const syncRecur = () => {
        const k = q('#x-recur').value;
        const preset = RECUR_PRESETS.find(([x]) => x === k)[2];
        q('#x-recur-custom').classList.toggle('hidden', k !== 'custom');
        draft.recur = k === 'none' ? null : k === 'custom' ? { every: Math.max(1, Number(q('#x-every').value) || 1), unit: q('#x-unit').value } : { ...preset };
        if (draft.recur && q('#x-until').value) draft.recur.until = q('#x-until').value;
        q('#x-recur-until').classList.toggle('hidden', !draft.recur);
        q('#x-recur-hint').classList.toggle('hidden', !draft.recur);
      };
      q('#x-recur').onchange = syncRecur; q('#x-every').oninput = syncRecur; q('#x-unit').onchange = syncRecur; q('#x-until').onchange = syncRecur;
    }
    if (q('#x-del')) armConfirm(q('#x-del'), async () => {
      try { closeSheet(); await store.remove('expenses', e.id); toast('Gelöscht'); } catch (err) { fail(err); }
    });

    q('#exp-form').onsubmit = async (ev) => {
      ev.preventDefault();
      const { x, res } = update();
      if (!x.amount) return (q('#x-err').textContent = 'Bitte einen Betrag eingeben (negativ = Erstattung).');
      if (!draft.category_id) return (q('#x-err').textContent = 'Bitte eine Kategorie wählen.');
      if (!draft.payer_id) return (q('#x-err').textContent = 'Bitte auswählen, wer bezahlt hat.');
      if (!(x.rate > 0)) return (q('#x-err').textContent = 'Bitte einen Wechselkurs eintragen.');
      if (!res.ok) return (q('#x-err').textContent = res.error);
      const row = {
        id: draft.id || uid(), category_id: draft.category_id, title: draft.title.trim() || null,
        amount: Math.round(x.amount * 100) / 100, currency: draft.currency, rate: x.rate, amount_eur: x.amount_eur,
        payer_id: draft.payer_id, split_mode: draft.split_mode, splits: x.splits, date: draft.date || today(),
        recur: draft.recur_parent ? null : draft.recur, recur_parent: draft.recur_parent || null,
        // nur mitsenden, wenn benutzt (die Spalte gibt es erst nach dem Datenbank-Update)
        spread_months: draft.spread > 1 ? draft.spread : draft.hadSpread ? null : undefined,
      };
      if (isFuel()) {
        const l = parseNum(draft.liters), km = parseInt(String(draft.odometer).replace(/\D/g, ''), 10);
        if (draft.liters && !(l > 0)) return (q('#x-err').textContent = 'Bitte gültige Liter eingeben.');
        row.liters = l > 0 ? Math.round(l * 100) / 100 : draft.hadFuel ? null : undefined;
        row.odometer = km >= 0 ? km : draft.hadFuel ? null : undefined;
      } else if (draft.hadFuel) { row.liters = null; row.odometer = null; }
      localStorage.setItem('hk-last-cat', draft.category_id);
      q('#x-save').disabled = true;
      try {
        await store.save('expenses', row);
        if (maintSel && (draft.maint !== origMaint || (draft.maint && (row.date !== e?.date || Number(row.spread_months || 1) !== Number(e?.spread_months || 1))))) {
          await linkExpenseMaint(row, origMaint, draft.maint);
        }
        closeSheet();
        toast(draft.id ? 'Gespeichert' : 'Eingetragen ✓');
        if (row.recur) store.materializeRecurring().catch(fail);
      } catch (err) {
        q('#x-save').disabled = false;
        if (/liters|odometer/.test(err.message)) err = new Error('Für Liter und Kilometerstand fehlt noch das Datenbank-Update (update-tanken.sql in Supabase ausführen).');
        fail(err);
      }
    };
  }, { save: true });
}

/** Ausgabe als Erledigung einer Wartung eintragen bzw. umhängen. */
async function linkExpenseMaint(exp, fromId, toId) {
  if (fromId && fromId !== toId) {
    const w = store.data.maintenance.find((x) => x.id === fromId);
    if (w) await store.save('maintenance', { ...w, events: (w.events || []).filter((ev) => ev.expense_id !== exp.id) });
  }
  if (!toId) return;
  const w = store.data.maintenance.find((x) => x.id === toId);
  if (!w) return;
  const evt = { id: uid(), date: exp.date, due: addMonths(exp.date, expenseMonths(exp, w.interval_months)), expense_id: exp.id, kind: 'expense' };
  const events = (w.events || []).filter((ev) => ev.expense_id !== exp.id);
  await store.save('maintenance', { ...w, events: [...events, evt] });
}

// ---------- Ausgleich ----------
function openSettle(from, to, cents, area) {
  const c = ctx();
  const cur = area ?? (ui.view === 'expenses' ? ui.listArea : ui.balArea);
  const areaId = cur === 'all' ? null : cur;
  const people = c.d.members;
  const sel = (id, cur) => `<select id="${id}">${people.map((m) => `<option value="${m.id}" ${m.id === cur ? 'selected' : ''}>${esc(c.name(m.id))}</option>`).join('')}</select>`;
  openSheet('Geldtransfer eintragen', `
    <form id="st-form" class="stack">
      <p class="muted small" style="margin:0">Für Geld, das direkt von einer Person an eine andere gegangen ist (Überweisung, bar, PayPal). Das verändert die Salden, ist aber keine Ausgabe.</p>
      <div><label class="f">Wer zahlt?</label>${sel('st-from', from || c.me?.id)}</div>
      <div><label class="f">An wen?</label>${sel('st-to', to || people.find((m) => m.id !== (from || c.me?.id))?.id)}</div>
      <div><label class="f">Betrag in €</label><input id="st-amount" inputmode="decimal" value="${cents ? numStr(cents / 100) : ''}" required></div>
      <div class="row"><div class="grow"><label class="f">Datum</label><input type="date" id="st-date" value="${today()}"></div>
      <div class="grow"><label class="f">Notiz (optional)</label><input id="st-note" placeholder="z. B. PayPal"></div></div>
      <div><label class="f">Bereich</label><select id="st-area"><option value="">Ohne Bereich (zählt nur im Gesamtsaldo)</option>${c.visAreas.map((a) => `<option value="${a.id}" ${a.id === areaId ? 'selected' : ''}>${esc(a.emoji)} ${esc(a.name)}</option>`).join('')}</select></div>
      <div class="err" id="st-err"></div>
      <button class="btn primary block">Als bezahlt markieren</button>
    </form>`, (el) => {
    el.querySelector('#st-form').onsubmit = async (ev) => {
      ev.preventDefault();
      const f = el.querySelector('#st-from').value, t = el.querySelector('#st-to').value;
      const amt = parseNum(el.querySelector('#st-amount').value);
      if (f === t) return (el.querySelector('#st-err').textContent = 'Zahler und Empfänger müssen verschieden sein.');
      if (!(amt > 0)) return (el.querySelector('#st-err').textContent = 'Bitte einen Betrag eingeben.');
      try {
        await store.save('settlements', { from_id: f, to_id: t, amount_eur: Math.round(amt * 100) / 100, date: el.querySelector('#st-date').value || today(), note: el.querySelector('#st-note').value.trim() || null, area_id: el.querySelector('#st-area').value || null });
        closeSheet(); toast('Ausgleich eingetragen 🤝');
      } catch (err) { fail(err); }
    };
  }, { save: true });
}


// ---------- Tricount-Import ----------
const GENERIC = new Set(['UNCATEGORIZED', 'OTHER']);
// Gleichmäßig geteilte Einträge (Tricount rundet im Export auf Cent) als „gleich“ übernehmen
const isEqual = (e) => {
  const v = Object.values(e.shares);
  return v.length > 1 && Math.max(...v) - Math.min(...v) <= 0.011 && Math.abs(v.reduce((a, b) => a + b, 0) - e.total) < 0.005;
};
function openTricountImport() {
  const st = { data: null, area: null, persons: {}, cats: {}, keywords: true, fileName: '', transfers: {} };
  const c0 = ctx();
  st.area = c0.visAreas[0]?.id;
  openSheet('Tricount-Import', `<div class="stack">
    <p class="muted small" style="margin:0">In Tricount: Tricount öffnen → Einstellungen → Exportieren → CSV. Jede Datei wird in einen Bereich importiert. Einträge, die schon vorhanden sind, werden übersprungen. Du kannst also gefahrlos mehrmals importieren.</p>
    <div><label class="f">CSV-Datei</label><input type="file" accept=".csv,text/csv,text/plain" id="tc-file"></div>
    <div><label class="f">In Bereich</label><select id="tc-area">${c0.visAreas.map((a) => `<option value="${a.id}">${esc(a.emoji)} ${esc(a.name)}</option>`).join('')}</select></div>
    <div id="tc-plan"></div></div>`, (el) => {
    const q = (s) => el.querySelector(s);

    const defaults = () => {
      const c = ctx();
      const names = new Set([...st.data.people, ...st.data.entries.map((e) => e.paid_by).filter(Boolean)]);
      st.persons = {};
      for (const n of names) st.persons[n] = c.d.members.find((m) => similarName(m.name, n) && m.name.toLowerCase().startsWith(n.toLowerCase().slice(0, 3)))?.id || 'new';
      st.cats = {};
      const areaCats = c.d.categories.filter((k) => k.area_id === st.area);
      for (const raw of Object.keys(st.data.categories)) {
        const [name] = splitCategory(raw);
        st.cats[raw] = areaCats.find((k) => similarName(k.name, name))?.id || 'new';
      }
    };

    const transferPairs = () => {
      const names = Object.keys(st.persons);
      return names.flatMap((a) => names.filter((b) => b !== a).map((b) => [a, b]));
    };

    // Alles berechnen, ohne zu speichern
    const plan = () => {
      const c = ctx();
      const areaCats = c.d.categories.filter((k) => k.area_id === st.area);
      const newCats = new Map(); // name -> emoji
      const catRef = {};
      for (const [raw, v] of Object.entries(st.cats)) {
        if (v !== 'new') { catRef[raw] = { id: v }; continue; }
        const [name, emoji] = splitCategory(raw);
        const existing = areaCats.find((k) => similarName(k.name, name));
        if (existing) { catRef[raw] = { id: existing.id }; continue; }
        if (!newCats.has(name)) newCats.set(name, emoji);
        catRef[raw] = { name };
      }
      const findByName = (name) => {
        const ex = areaCats.find((k) => similarName(k.name, name));
        if (ex) return { id: ex.id };
        for (const n of newCats.keys()) if (similarName(n, name)) return { name: n };
        return null;
      };
      const areaCatIds = new Set(areaCats.map((k) => k.id));
      const keyOf = (date, amt, title) => `${date}|${Number(amt).toFixed(2)}|${String(title || '').toLowerCase().trim()}`;
      const existing = new Map();
      for (const e of c.d.expenses) if (areaCatIds.has(e.category_id)) { const k = keyOf(e.date, e.amount_eur, e.title); if (!existing.has(k)) existing.set(k, []); existing.get(k).push(e); }
      const rows = [], fixes = [];
      let dupes = 0, zero = 0, byKeyword = 0;
      const bal = {};
      const fileTransfers = [];
      for (const e of st.data.entries) {
        if (e.isTransfer) {
          for (const [to, v] of Object.entries(e.shares)) if (to !== e.paid_by && v > 0) fileTransfers.push({ a: e.paid_by, b: to, amt: v, date: e.date });
          continue;
        }
        if (!e.total || !Object.keys(e.shares).length) { zero++; continue; }
        const k = keyOf(e.date, e.total, e.description);
        if (existing.get(k)?.length) {
          const ex = existing.get(k).shift();
          dupes++;
          // früher importierte, gleich geteilte Einträge auf exakte Teilung umstellen
          if (isEqual(e) && ex.split_mode === 'amount') fixes.push({ ...ex, split_mode: 'equal', splits: Object.fromEntries(Object.keys(ex.splits || {}).map((id) => [id, null])) });
          continue;
        }
        let ref = catRef[e.category];
        if (st.keywords && GENERIC.has(e.category)) {
          const rule = KEYWORD_RULES.find(([re]) => re.test(e.description));
          const hit = rule && findByName(rule[1]);
          if (hit) { ref = hit; byKeyword++; }
        }
        rows.push({ e, ref });
        bal[e.paid_by] = (bal[e.paid_by] || 0) + toCents(e.total);
        const n = Object.keys(e.shares).length;
        for (const [p, v] of Object.entries(e.shares)) bal[p] = (bal[p] || 0) - (isEqual(e) ? (e.total * 100) / n : toCents(v));
      }
      for (const k of Object.keys(bal)) bal[k] = roundHalfEven(bal[k]);
      // Transfers (mit Notiz „Tricount“, damit ein zweiter Import sie erkennt)
      const transfers = [];
      let trDupes = 0;
      const lastDate = st.data.entries.reduce((m, e) => (e.date > m ? e.date : m), '0000');
      const typed = transferPairs().map(([a, b]) => ({ a, b, amt: parseNum(st.transfers[a + '|' + b]), date: lastDate })).filter((t) => t.amt > 0);
      for (const { a, b, amt, date } of [...fileTransfers, ...typed]) {
        const from = st.persons[a], to = st.persons[b];
        const known = from !== 'new' && to !== 'new' && c.d.settlements.some((x) => x.area_id === st.area && x.from_id === from && x.to_id === to && Math.abs(Number(x.amount_eur) - amt) < 0.005 && x.note === 'Tricount');
        if (known) { trDupes++; continue; }
        transfers.push({ a, b, amt, date });
        bal[a] = (bal[a] || 0) + toCents(amt);
        bal[b] = (bal[b] || 0) - toCents(amt);
      }
      return { rows, fixes, dupes, zero, byKeyword, newCats, bal, transfers, trDupes };
    };

    const renderPlan = () => {
      const box = q('#tc-plan');
      if (!st.data) { box.innerHTML = ''; return; }
      const c = ctx();
      const p = plan();
      const areaCats = c.d.categories.filter((k) => k.area_id === st.area);
      const area = c.areaById.get(st.area);
      box.innerHTML = `
        <div class="card" style="margin:0 0 12px"><h2>Personen</h2>
          ${Object.keys(st.persons).map((n) => `<div class="row" style="margin-bottom:6px"><span class="grow">${esc(n)} <span class="muted">→</span></span>
            <select data-person="${esc(n)}" style="width:55%">${c.d.members.map((m) => `<option value="${m.id}" ${st.persons[n] === m.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}<option value="new" ${st.persons[n] === 'new' ? 'selected' : ''}>＋ neu anlegen</option></select></div>`).join('')}
          <p class="muted small" style="margin:4px 0 0">Neue Personen werden dem Bereich ${esc(area?.name)} zugeordnet.</p>
        </div>
        <div class="card" style="margin:0 0 12px"><h2>Kategorien</h2>
          ${Object.entries(st.data.categories).sort((a, b) => b[1] - a[1]).map(([raw, n]) => {
            const [name, emoji] = splitCategory(raw);
            return `<div class="row" style="margin-bottom:6px"><span class="grow small">${esc(raw === 'UNCATEGORIZED' ? 'ohne Kategorie' : raw)} <span class="muted">(${n})</span></span>
            <select data-cat="${esc(raw)}" style="width:55%">${areaCats.map((k) => `<option value="${k.id}" ${st.cats[raw] === k.id ? 'selected' : ''}>${esc(k.emoji)} ${esc(k.name)}</option>`).join('')}<option value="new" ${st.cats[raw] === 'new' ? 'selected' : ''}>＋ neu: ${esc(emoji)} ${esc(name)}</option></select></div>`;
          }).join('')}
          <label class="row small" style="margin-top:8px"><input type="checkbox" id="tc-kw" ${st.keywords ? 'checked' : ''}> Einträge ohne Kategorie nach Stichwort zuordnen (z. B. Lidl → Lebensmittel, Tanken → Tanken)</label>
        </div>
        <div class="card" style="margin:0 0 12px"><h2>Geldtransfers aus Tricount</h2>
          <p class="muted small" style="margin:-4px 0 8px">Tricount exportiert Transfers nicht. Trage hier ein, wie viel insgesamt in jede Richtung überwiesen wurde (steht in der Tricount-Übersicht je Person). Leer lassen, wenn es keine gab.</p>
          ${transferPairs().map(([a, b]) => `<div class="row" style="margin-bottom:6px"><span class="grow small">${esc(a)} → ${esc(b)}</span>
            <input data-tr="${esc(a)}|${esc(b)}" inputmode="decimal" placeholder="0,00 €" style="width:120px" value="${esc(st.transfers[a + '|' + b] || '')}"></div>`).join('')}
          ${p.trDupes ? `<p class="muted small" style="margin:4px 0 0">${p.trDupes} Transfers sind schon eingetragen und werden übersprungen.</p>` : ''}
        </div>
        <div class="card" style="margin:0 0 12px"><h2>Vorschau</h2>
          <p style="margin:0 0 6px"><b>${p.rows.length}</b> Einträge werden importiert${p.byKeyword ? `, davon ${p.byKeyword} per Stichwort einsortiert` : ''}.</p>
          ${p.dupes ? `<p class="muted small" style="margin:0 0 6px">${p.dupes} sind schon vorhanden und werden übersprungen.</p>` : ''}
          ${p.fixes.length ? `<p class="small" style="margin:0 0 6px">${p.fixes.length} schon importierte Einträge werden auf exakt halbe Anteile korrigiert (wie in Tricount, behebt Cent-Abweichungen).</p>` : ''}
          ${p.zero ? `<p class="muted small" style="margin:0 0 6px">${p.zero} Einträge mit 0 € werden übersprungen.</p>` : ''}
          ${p.newCats.size ? `<p class="muted small" style="margin:0 0 6px">Neue Kategorien: ${[...p.newCats].map(([n, e]) => esc(e + ' ' + n)).join(', ')}</p>` : ''}
          ${Object.keys(p.bal).length ? `<p class="small" style="margin:8px 0 0">${p.dupes ? 'Änderung am Saldo durch diesen Import' : 'Saldo aus dieser Datei (sollte zu Tricount passen)'}: ${Object.entries(p.bal).map(([n, v]) => `<b>${esc(n)}</b> <span class="${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}">${v > 0 ? '+' : ''}${fmtC(v)}</span>`).join(' · ')}</p>` : ''}
        </div>
        <div class="err" id="tc-err"></div>
        <button class="btn primary block" id="tc-go" ${p.rows.length || p.fixes.length || p.transfers.length ? '' : 'disabled'}>${p.rows.length ? `${p.rows.length} Einträge importieren` : p.fixes.length ? `${p.fixes.length} Einträge korrigieren` : 'Übernehmen'}${p.transfers.length ? ` + ${p.transfers.length} Transfer${p.transfers.length > 1 ? 's' : ''}` : ''}</button>`;
      box.querySelectorAll('[data-person]').forEach((s) => (s.onchange = () => { st.persons[s.dataset.person] = s.value; renderPlan(); }));
      box.querySelectorAll('[data-cat]').forEach((s) => (s.onchange = () => { st.cats[s.dataset.cat] = s.value; renderPlan(); }));
      q('#tc-kw').onchange = (ev) => { st.keywords = ev.target.checked; renderPlan(); };
      box.querySelectorAll('[data-tr]').forEach((inp) => (inp.onchange = () => { st.transfers[inp.dataset.tr] = inp.value.trim(); renderPlan(); }));
      q('#tc-go').onclick = () => run().catch((err) => { q('#tc-go').disabled = false; q('#tc-go').textContent = 'Erneut versuchen'; fail(err); });
    };

    const run = async () => {
      const btn = q('#tc-go');
      btn.disabled = true; btn.textContent = 'Importiere …';
      // 1. Personen
      const memberOf = {};
      for (const [n, v] of Object.entries(st.persons)) {
        if (v === 'new') {
          const m = await store.save('members', { name: n, area_ids: [st.area], role: 'member' });
          memberOf[n] = m.id;
        } else {
          memberOf[n] = v;
          const m = store.data.members.find((x) => x.id === v);
          if (m && !(m.area_ids || []).includes(st.area)) await store.save('members', { ...m, area_ids: [...(m.area_ids || []), st.area] });
        }
      }
      // 2. Kategorien
      const p = plan();
      const newCatId = {};
      let sort = store.data.categories.length;
      for (const [name, emoji] of p.newCats) {
        const k = await store.save('categories', { area_id: st.area, name, emoji, sort: sort++ });
        newCatId[name] = k.id;
      }
      // 3. Ausgaben
      const rows = p.rows.map(({ e, ref }) => ({
        category_id: ref.id || newCatId[ref.name], title: e.description || null,
        amount: e.total, currency: 'EUR', rate: 1, amount_eur: e.total,
        payer_id: memberOf[e.paid_by], split_mode: isEqual(e) ? 'equal' : 'amount',
        splits: Object.fromEntries(Object.entries(e.shares).map(([n, v]) => [memberOf[n], isEqual(e) ? null : v])),
        date: e.date, recur: null, recur_parent: null,
      }));
      const bad = rows.filter((r) => !r.payer_id || !r.category_id);
      if (bad.length) throw new Error(`${bad.length} Einträge ohne Zahler oder Kategorie.`);
      if (rows.length || p.fixes.length) await store.bulkSave('expenses', [...rows, ...p.fixes], (done, all) => { btn.textContent = `Importiere … ${done}/${all}`; });
      for (const t of p.transfers) {
        await store.save('settlements', { from_id: memberOf[t.a], to_id: memberOf[t.b], amount_eur: Math.round(t.amt * 100) / 100, area_id: st.area, date: t.date, note: 'Tricount' });
      }
      closeSheet();
      toast([rows.length && `${rows.length} Einträge importiert`, p.fixes.length && `${p.fixes.length} korrigiert`, p.transfers.length && `${p.transfers.length} Transfers eingetragen`].filter(Boolean).join(', ') + ' ✓');
    };

    q('#tc-area').onchange = (ev) => { st.area = ev.target.value; if (st.data) defaults(); renderPlan(); };
    q('#tc-file').onchange = async (ev) => {
      const file = ev.target.files[0];
      if (!file) return;
      try {
        st.data = readTricount(await file.text());
        st.fileName = file.name;
        const c = ctx();
        const fn = file.name.toLowerCase().replace(/ä/g, 'a').replace(/ö/g, 'o').replace(/ü/g, 'u');
        const guess = c.visAreas.find((a) => fn.includes(a.name.toLowerCase().replace(/ä/g, 'a').replace(/ö/g, 'o').replace(/ü/g, 'u')));
        if (guess) { st.area = guess.id; q('#tc-area').value = guess.id; }
        defaults();
        renderPlan();
      } catch (err) { st.data = null; renderPlan(); fail(err); }
    };
  });
}

// ---------- Zweistufige Bestätigung statt Browser-Dialog ----------
function armConfirm(btn, fn) {
  btn.onclick = (ev) => {
    ev.preventDefault(); ev.stopPropagation();
    if (btn.dataset.armed) { delete btn.dataset.armed; fn(); return; }
    btn.dataset.armed = '1';
    const old = btn.innerHTML;
    btn.innerHTML = btn.dataset.confirm || 'Sicher?';
    btn.classList.add('danger');
    setTimeout(() => { if (btn.isConnected && btn.dataset.armed) { delete btn.dataset.armed; btn.innerHTML = old; } }, 3000);
  };
}

// ---------- Aktionen ----------
const actions = {
  tab: (el) => navTo(el.dataset.v),
  filter: (el) => { ui[el.dataset.k] = el.dataset.v; render(); },
  'new-expense': () => openExpense(null),
  'edit-expense': (el) => openExpense(el.dataset.id),
  settle: (el) => openSettle(el.dataset.from, el.dataset.to, Number(el.dataset.cents) || 0, ui.balArea),
  'del-settlement': (el) => store.remove('settlements', el.dataset.id).then(() => toast('Gelöscht')),
  'stat-tab': (el) => { ui.statTab = el.dataset.v; window.scrollTo(0, 0); render(); },
  'stat-mode': (el) => { ui.statMode = el.dataset.v; render(); },
  'stat-area': (el) => { ui.statArea = el.dataset.v; render(); },
  'stat-month': (el) => { ui.statPeriod = 'm:' + el.dataset.v; render(); },
  'close-sheet': () => closeSheet(),
  'search-open': () => { ui.search = ''; render(); setTimeout(() => $('#search')?.focus(), 30); },
  'search-close': () => { ui.search = null; render(); },
  'maint-open': (el) => openMaintItem(el.dataset.id),
  'maint-new': () => openMaintItem(null),
  'maint-presets': () => openMaintPresets(),
  'maint-loose': (el) => openLooseRepair(el.dataset.id),
  'maint-ics': () => downloadIcs(maintData(ctx()).items.filter((w) => w.st.due).map((w) => ({ ...w, due: w.st.due })), 'Wartung'),
  'push-on': () => pushOn(),
  'push-off': () => pushOff(),
  'push-test': () => pushTest(),
  'maint-notify': async () => {
    const r = await Notification.requestPermission();
    if (r === 'granted') { toast('Erinnerungen aktiv ✓'); notifyMaint(); } else toast('Keine Erlaubnis für Benachrichtigungen', true);
    render();
  },
  'close-sheet-bg': (el, ev) => { if (ev.target === el) closeSheet(); },
  'new-household': () => openSheet('Neuer Haushalt', householdForm(false), (s) => (s.querySelector('#hh-form').onsubmit = submitHousehold)),
  'del-household': async () => {
    await store.adapter.deleteHousehold(store.hid);
    store.hid = null;
    await start();
  },
  'leave-household': async () => { await store.adapter.leaveHousehold(store.hid); store.hid = null; await start(); },
  'toggle-member-area': (el) => {
    const m = store.data.members.find((x) => x.id === el.dataset.id);
    const set = new Set(m.area_ids || []);
    set.has(el.dataset.area) ? set.delete(el.dataset.area) : set.add(el.dataset.area);
    return store.save('members', { ...m, area_ids: [...set] });
  },
  'del-member': (el) => store.remove('members', el.dataset.id),
  invite: async (el) => {
    const m = store.data.members.find((x) => x.id === el.dataset.id);
    const code = await store.adapter.inviteCode(m.id);
    const link = `${location.origin}${location.pathname}#invite=${code}`;
    openSheet(`${m.name} einladen`, `<div class="stack">
      <p>Schicke ${esc(m.name)} diesen Link. Nach der Anmeldung ist die Person automatisch mit den Bereichen <b>${(m.area_ids || []).map((a) => esc(store.data.areas.find((x) => x.id === a)?.name)).join(', ') || '(keine)'}</b> dabei.</p>
      <div class="code">${esc(link)}</div>
      <div class="row"><button class="btn primary grow" id="inv-share">Teilen</button><button class="btn grow" id="inv-copy">Kopieren</button></div>
      <p class="muted small">Der Link funktioniert genau einmal. Wer schon einen eigenen Haushalt hat, kann trotzdem beitreten und oben zwischen den Haushalten wechseln.</p></div>`, (s) => {
      s.querySelector('#inv-copy').onclick = () => navigator.clipboard.writeText(link).then(() => toast('Kopiert'));
      s.querySelector('#inv-share').onclick = () => (navigator.share ? navigator.share({ title: 'Haushaltskasse', text: `Einladung zu ${store.household?.name}`, url: link }).catch(() => {}) : navigator.clipboard.writeText(link).then(() => toast('Kopiert')));
    });
  },
  'pick-emoji': (el) => {
    const row = store.data[el.dataset.table].find((x) => x.id === el.dataset.id);
    emojiPicker(row.emoji, (emoji) => store.save(el.dataset.table, { ...row, emoji }).catch(fail));
  },
  'add-area': async () => {
    const area = await store.save('areas', { name: 'Neuer Bereich', emoji: '📁', sort: store.data.areas.length });
    const me = store.me;
    if (me) await store.save('members', { ...me, area_ids: [...(me.area_ids || []), area.id] });
    toast('Bereich angelegt – jetzt umbenennen und Personen zuordnen');
  },
  'del-area': async (el) => {
    const cats = store.data.categories.filter((k) => k.area_id === el.dataset.id).map((k) => k.id);
    if (store.data.expenses.some((e) => cats.includes(e.category_id))) throw new Error('Dieser Bereich hat noch Ausgaben. Verschiebe oder lösche zuerst deren Kategorien.');
    for (const k of cats) await store.remove('categories', k);
    for (const m of store.data.members.filter((x) => (x.area_ids || []).includes(el.dataset.id))) {
      await store.save('members', { ...m, area_ids: m.area_ids.filter((a) => a !== el.dataset.id) });
    }
    await store.remove('areas', el.dataset.id);
  },
  'add-cat': (el) => store.save('categories', { area_id: el.dataset.area, name: 'Neue Kategorie', emoji: '🏷️', sort: store.data.categories.length }),
  'del-cat': (el) => {
    if (store.data.expenses.some((e) => e.category_id === el.dataset.id)) throw new Error('Diese Kategorie hat noch Ausgaben. Ordne sie stattdessen einem anderen Bereich zu oder benenne sie um.');
    return store.remove('categories', el.dataset.id);
  },
  tricount: () => openTricountImport(),
  export: () => {
    const blob = new Blob([store.exportJson()], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `haushaltskasse-${today()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  },
  'set-password': () => openSheet('Passwort festlegen', `<form id="pw-set" class="stack">
      <p class="muted small" style="margin:0">Damit kannst du dich künftig ohne E-Mail-Code anmelden.</p>
      <input type="password" id="pw-new" placeholder="Neues Passwort (mind. 6 Zeichen)" minlength="6" required autocomplete="new-password">
      <div class="err" id="pw-err"></div>
      <button class="btn primary block">Speichern</button></form>`, (el) => {
    el.querySelector('#pw-set').onsubmit = async (ev) => {
      ev.preventDefault();
      try { await store.adapter.setPassword(el.querySelector('#pw-new').value); closeSheet(); toast('Passwort gespeichert ✓'); } catch (err) { el.querySelector('#pw-err').textContent = authError(err); }
    };
  }),
  logout: async () => { await store.adapter.logout(); location.reload(); },
};

const changes = {
  'switch-household': (el) => store.open(el.value),
  'stat-period': (el) => { ui.statPeriod = el.value; render(); },
  'set-me': (el) => { store.adapter.setMe(store.hid, el.value); render(); },
  'hh-name': (el) => el.value.trim() && store.save('households', { ...store.household, name: el.value.trim() }),
  'member-name': (el) => el.value.trim() && store.save('members', { ...store.data.members.find((m) => m.id === el.dataset.id), name: el.value.trim() }),
  'member-role': (el) => store.save('members', { ...store.data.members.find((m) => m.id === el.dataset.id), role: el.value }),
  'area-name': (el) => el.value.trim() && store.save('areas', { ...store.data.areas.find((a) => a.id === el.dataset.id), name: el.value.trim() }),
  'cat-name': (el) => el.value.trim() && store.save('categories', { ...store.data.categories.find((a) => a.id === el.dataset.id), name: el.value.trim() }),
  'cat-area': (el) => store.save('categories', { ...store.data.categories.find((a) => a.id === el.dataset.id), area_id: el.value }),
  import: async (el) => {
    const file = el.files[0];
    if (!file) return;
    await store.importJson(await file.text(), store.me?.name || 'Ich');
    toast('Import fertig – als neuer Haushalt angelegt');
  },
};

document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-action]');
  if (!el || el.closest('.sheet-body form')) return;
  const fn = actions[el.dataset.action];
  if (!fn) return;
  if (el.dataset.confirm && !el.dataset.armed) {
    ev.preventDefault();
    el.dataset.armed = '1';
    const old = el.innerHTML;
    el.innerHTML = `<span class="small">${esc(el.dataset.confirm)}</span>`;
    setTimeout(() => { if (el.isConnected && el.dataset.armed) { delete el.dataset.armed; el.innerHTML = old; } }, 3000);
    return;
  }
  delete el.dataset.armed;
  try { const r = fn(el, ev); if (r?.catch) r.catch(fail); } catch (e) { fail(e); }
});
document.addEventListener('change', (ev) => {
  const el = ev.target.closest('[data-change]');
  if (!el) return;
  try { const r = changes[el.dataset.change]?.(el, ev); if (r?.catch) r.catch(fail); } catch (e) { fail(e); }
});
document.addEventListener('input', (ev) => {
  if (ev.target.id !== 'search') return;
  ui.search = ev.target.value;
  $('#search-results').innerHTML = searchResults(ctx());
});
document.addEventListener('submit', (ev) => {
  if (ev.target.id !== 'add-member') return;
  ev.preventDefault();
  const name = $('#new-member').value.trim();
  if (!name) return;
  const areaIds = ctx().visAreas.map((a) => a.id);
  store.save('members', { name, area_ids: areaIds, role: 'member' }).then(() => toast(`${name} hinzugefügt – Bereiche unten anpassen`)).catch(fail);
});
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeSheet(); });

// Bildschirmtastatur: sichtbare Höhe als CSS-Variable, damit das Eingabefenster nicht unter der Tastatur verschwindet
if (window.visualViewport) {
  const setVh = () => document.documentElement.style.setProperty('--vvh', `${window.visualViewport.height}px`);
  window.visualViewport.addEventListener('resize', setVh);
  setVh();
}
// Fokussiertes Feld in den sichtbaren Bereich holen, wenn die Tastatur aufgeht
document.addEventListener('focusin', (ev) => {
  if (ev.target.closest?.('.sheet')) setTimeout(() => ev.target.scrollIntoView({ block: 'center', behavior: 'smooth' }), 300);
});

// Gespeicherte Anmeldung möglichst nicht vom Browser aufräumen lassen
if (navigator.storage?.persist) navigator.storage.persisted().then((p) => p || navigator.storage.persist()).catch(() => {});

// Service Worker: neue Versionen sofort holen und die App dann einmal neu laden
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloaded = false;
  // Vor dem Neuladen warten, bis eine laufende Erneuerung der Anmeldung fertig gespeichert ist.
  // Sonst geht der neue Anmelde-Schlüssel verloren und man ist nach dem Update abgemeldet.
  navigator.serviceWorker.addEventListener('controllerchange', async () => {
    if (!hadController || reloaded || $('#sheet-root').innerHTML) return;
    reloaded = true;
    try { await authReady; await store.adapter.sb?.auth.getSession(); } catch { /* egal */ }
    setTimeout(() => location.reload(), 300);
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  }).catch(() => {});
}
window.__hk = { store, cloudConfigured };
boot();
