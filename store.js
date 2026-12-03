// Datenhaltung: gleiche Schnittstelle für "lokal" (nur dieses Gerät) und "cloud" (Supabase, mehrere Geräte).
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { dueOccurrences, isoDate, toCents } from './calc.js';
import { getRate } from './fx.js';

export const TABLES = ['areas', 'categories', 'members', 'expenses', 'settlements', 'maintenance'];
// Tabellen, die erst mit einem späteren Datenbank-Update dazukamen: fehlen sie, läuft die App trotzdem
const OPTIONAL = new Set(['maintenance']);
export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Math.random().toString(36).slice(2) + Date.now().toString(36));
export const cloudConfigured = () => Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

// Spalten je Tabelle (alles andere wird vor dem Speichern entfernt)
const COLUMNS = {
  households: ['id', 'name'],
  areas: ['id', 'household_id', 'name', 'emoji', 'sort'],
  categories: ['id', 'household_id', 'area_id', 'name', 'emoji', 'sort'],
  members: ['id', 'household_id', 'name', 'area_ids', 'role'],
  expenses: ['id', 'household_id', 'category_id', 'title', 'amount', 'currency', 'rate', 'amount_eur', 'payer_id', 'split_mode', 'splits', 'date', 'recur', 'recur_parent', 'spread_months', 'liters', 'odometer'],
  settlements: ['id', 'household_id', 'from_id', 'to_id', 'amount_eur', 'area_id', 'date', 'note'],
  maintenance: ['id', 'household_id', 'area_id', 'name', 'emoji', 'interval_months', 'note', 'events', 'sort'],
};
// undefined-Werte weglassen (z. B. spread_months, solange die Spalte in der Datenbank optional ist)
const pick = (table, row) => Object.fromEntries(COLUMNS[table].filter((k) => k in row && row[k] !== undefined).map((k) => [k, row[k]]));

export const DEFAULT_AREAS = [
  { name: 'Allgemein', emoji: '🏠', cats: [['Lebensmittel', '🛒'], ['Miete', '🔑'], ['Nebenkosten', '💡'], ['Sport', '🏋️'], ['Restaurant', '🍽️'], ['Sonstiges', '📦']] },
  { name: 'Camper', emoji: '🚐', cats: [['Elektronik', '🔌'], ['Möbel', '🛋️'], ['Werkzeug', '🔧'], ['Ausbau', '🪚']] },
  { name: 'Vanlife', emoji: '🏕️', cats: [['Tanken', '⛽'], ['Stellplätze', '🅿️'], ['Maut', '🛣️'], ['Reparatur', '🛠️']] },
];

// ---------------- Lokal ----------------
const LOCAL_KEY = 'hk-local-v1';
class LocalAdapter {
  mode = 'local';
  constructor() {
    try { this.db = JSON.parse(localStorage.getItem(LOCAL_KEY)); } catch { this.db = null; }
    if (!this.db) this.db = { households: [] };
    for (const t of TABLES) this.db[t] ||= [];
  }
  persist() { localStorage.setItem(LOCAL_KEY, JSON.stringify(this.db)); }
  async init() { return { user: { local: true } }; }
  async listHouseholds() { return this.db.households; }
  async load(hid) { return Object.fromEntries(TABLES.map((t) => [t, this.db[t].filter((r) => r.household_id === hid)])); }
  async upsert(table, row) {
    const list = this.db[table];
    const i = list.findIndex((r) => r.id === row.id);
    if (i >= 0) list[i] = { ...list[i], ...row }; else list.push(row);
    this.persist();
  }
  async upsertMany(table, rows) {
    const list = this.db[table];
    for (const row of rows) {
      const i = list.findIndex((r) => r.id === row.id);
      if (i >= 0) list[i] = { ...list[i], ...row }; else list.push(row);
    }
    this.persist();
  }
  async insertIfMissing(table, row) {
    if (table === 'expenses' && this.db.expenses.some((e) => e.recur_parent === row.recur_parent && e.date === row.date)) return;
    await this.upsert(table, row);
  }
  async remove(table, id) { this.db[table] = this.db[table].filter((r) => r.id !== id); this.persist(); }
  async createHousehold(name, myName) {
    const h = { id: uid(), name };
    this.db.households.push(h);
    const m = { id: uid(), household_id: h.id, name: myName, area_ids: [], role: 'admin' };
    this.db.members.push(m);
    this.persist();
    localStorage.setItem('hk-me-' + h.id, m.id);
    return h.id;
  }
  async deleteHousehold(hid) {
    this.db.households = this.db.households.filter((h) => h.id !== hid);
    for (const t of TABLES) this.db[t] = this.db[t].filter((r) => r.household_id !== hid);
    this.persist();
  }
  meId(hid, members) {
    const id = localStorage.getItem('hk-me-' + hid);
    return members.some((m) => m.id === id) ? id : members[0]?.id;
  }
  setMe(hid, id) { localStorage.setItem('hk-me-' + hid, id); }
  subscribe() { return () => {}; }
}

// ---------------- Supabase ----------------
class CloudAdapter {
  mode = 'cloud';
  async init() {
    const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.80.0/+esm');
    this.sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      db: { schema: 'haushalt' }, // eigenes Schema, damit sich das Supabase-Projekt mit anderen Apps teilen lässt
      auth: { persistSession: true, detectSessionInUrl: true, flowType: 'implicit', storageKey: 'hk-auth' },
    });
    const { data } = await this.sb.auth.getSession();
    this.user = data.session?.user || null;
    return { user: this.user };
  }
  onAuth(cb) { this.sb.auth.onAuthStateChange((_e, session) => { this.user = session?.user || null; cb(this.user); }); }
  async sendLogin(email) {
    const redirect = location.origin + location.pathname;
    const { error } = await this.sb.auth.signInWithOtp({ email, options: { emailRedirectTo: redirect } });
    if (error) throw error;
  }
  async verifyCode(email, token) {
    // Neue Nutzer bekommen die Mail „Confirm signup“, deren Code den Typ 'signup' hat
    let { data, error } = await this.sb.auth.verifyOtp({ email, token, type: 'email' });
    if (error) ({ data, error } = await this.sb.auth.verifyOtp({ email, token, type: 'signup' }));
    if (error) throw error;
    this.user = data.user;
  }
  async loginPassword(email, password) {
    const { data, error } = await this.sb.auth.signInWithPassword({ email, password });
    if (error) throw error;
    this.user = data.user;
  }
  async setPassword(password) {
    const { error } = await this.sb.auth.updateUser({ password });
    if (error) throw error;
  }
  // nur dieses Gerät abmelden (nicht alle Geräte und nicht die anderen Apps im selben Supabase-Projekt)
  async logout() { await this.sb.auth.signOut({ scope: 'local' }); this.user = null; }
  check({ data, error }) { if (error) throw new Error(error.message); return data; }
  async listHouseholds() { return this.check(await this.sb.from('households').select('id,name').order('created_at')); }
  async load(hid) {
    const res = await Promise.all(TABLES.map((t) => this.sb.from(t).select('*').eq('household_id', hid)));
    this.missing = new Set();
    return Object.fromEntries(TABLES.map((t, i) => {
      if (res[i].error && OPTIONAL.has(t)) { this.missing.add(t); return [t, []]; }
      return [t, this.check(res[i])];
    }));
  }
  async upsert(table, row) { this.check(await this.sb.from(table).upsert(row)); }
  async upsertMany(table, rows) { this.check(await this.sb.from(table).upsert(rows)); }
  async insertIfMissing(table, row) {
    const { error } = await this.sb.from(table).insert(row);
    if (error && error.code !== '23505') throw new Error(error.message); // 23505 = schon vorhanden
  }
  async remove(table, id) { this.check(await this.sb.from(table).delete().eq('id', id)); }
  async createHousehold(name, myName) { return this.check(await this.sb.rpc('create_household', { p_name: name, p_my_name: myName })); }
  async deleteHousehold(hid) { this.check(await this.sb.from('households').delete().eq('id', hid)); }
  async claimInvite(code) { return this.check(await this.sb.rpc('claim_invite', { p_code: code })); }
  async inviteCode(memberId) { return this.check(await this.sb.rpc('invite_code', { p_member: memberId })); }
  async leaveHousehold(hid) { this.check(await this.sb.rpc('leave_household', { p_household: hid })); }
  // Push-Erinnerungen (Edge Function "wartung-push", siehe supabase/functions)
  async pushCall(body) {
    const { data, error } = await this.sb.functions.invoke('wartung-push', { body });
    if (error) {
      const status = error.context?.status;
      if (status === 404) throw new Error('Der Push-Dienst ist in Supabase noch nicht eingerichtet (Edge Function „wartung-push“ fehlt).');
      let msg = error.message;
      try { msg = (await error.context.json()).error || msg; } catch { /* egal */ }
      throw new Error(msg);
    }
    return data;
  }
  async pushKey() { return (await this.pushCall({ action: 'key' })).publicKey; }
  async pushTest(endpoint) { return this.pushCall({ action: 'test', endpoint }); }
  async savePushSub(endpoint, p256dh, auth) {
    const { error } = await this.sb.rpc('save_push_sub', { p_endpoint: endpoint, p_p256dh: p256dh, p_auth: auth });
    if (error) throw new Error(/save_push_sub/.test(error.message) ? 'In Supabase fehlt noch das SQL-Update für Push (update-push.sql).' : error.message);
  }
  async deletePushSub(endpoint) { await this.sb.rpc('delete_push_sub', { p_endpoint: endpoint }); }
  meId(_hid, members) { return members.find((m) => m.user_id === this.user?.id)?.id; }
  setMe() {}
  subscribe(hid, cb) {
    let t = null;
    const debounced = () => { clearTimeout(t); t = setTimeout(cb, 300); };
    const ch = this.sb.channel('hh-' + hid);
    for (const table of TABLES.filter((t) => !this.missing?.has(t))) ch.on('postgres_changes', { event: '*', schema: 'haushalt', table, filter: `household_id=eq.${hid}` }, debounced);
    ch.on('postgres_changes', { event: '*', schema: 'haushalt', table: 'households', filter: `id=eq.${hid}` }, debounced);
    ch.subscribe();
    return () => this.sb.removeChannel(ch);
  }
}

// ---------------- Store ----------------
export class Store {
  constructor() {
    this.adapter = cloudConfigured() ? new CloudAdapter() : new LocalAdapter();
    this.mode = this.adapter.mode;
    this.households = [];
    this.hid = null;
    this.data = this.empty();
    this.listeners = new Set();
    this.unsub = () => {};
  }
  empty() { return Object.fromEntries(TABLES.map((t) => [t, []])); }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() { for (const fn of this.listeners) fn(); }

  get household() { return this.households.find((h) => h.id === this.hid) || null; }
  get meId() { return this.hid ? this.adapter.meId(this.hid, this.data.members) : null; }
  get me() { return this.data.members.find((m) => m.id === this.meId) || null; }
  /** Tabelle fehlt in der Datenbank (SQL-Update noch nicht ausgeführt)? */
  missing(table) { return Boolean(this.adapter.missing?.has(table)); }
  get isAdmin() { return this.mode === 'local' || this.me?.role === 'admin'; }

  async init() { return this.adapter.init(); }

  async refreshHouseholds() {
    this.households = await this.adapter.listHouseholds();
    return this.households;
  }

  async open(hid) {
    this.unsub();
    this.hid = hid;
    localStorage.setItem('hk-last-household', hid);
    await this.reload();
    this.unsub = this.adapter.subscribe(hid, () => this.reload());
    this.materializeRecurring().catch((e) => console.warn('Wiederholungen:', e));
  }

  async reload() {
    if (!this.hid) return;
    const d = await this.adapter.load(this.hid);
    for (const t of TABLES) d[t].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || String(a.created_at || '').localeCompare(String(b.created_at || '')));
    this.data = d;
    if (this.mode === 'cloud') await this.refreshHouseholds();
    this.emit();
  }

  async save(table, row) {
    if (table === 'households') {
      const h = pick(table, row);
      await this.adapter.upsert(table, h);
      const i = this.households.findIndex((x) => x.id === h.id);
      if (i >= 0) this.households[i] = { ...this.households[i], ...h };
      this.emit();
      return h;
    }
    const clean = pick(table, { household_id: this.hid, ...row, id: row.id || uid() });
    const list = this.data[table];
    const i = list.findIndex((r) => r.id === clean.id);
    const before = i >= 0 ? list[i] : null;
    if (i >= 0) list[i] = { ...list[i], ...clean }; else list.push(clean);
    this.emit();
    try { await this.adapter.upsert(table, clean); } catch (e) {
      if (before) list[i] = before; else list.splice(list.indexOf(clean), 1);
      this.emit();
      throw e;
    }
    return clean;
  }

  /** Viele Zeilen auf einmal speichern (z. B. Import), danach einmal neu laden. */
  async bulkSave(table, rows, onProgress) {
    const clean = rows.map((r) => pick(table, { household_id: this.hid, ...r, id: r.id || uid() }));
    for (let i = 0; i < clean.length; i += 200) {
      await this.adapter.upsertMany(table, clean.slice(i, i + 200));
      onProgress?.(Math.min(i + 200, clean.length), clean.length);
    }
    await this.reload();
    return clean;
  }

  async remove(table, id) {
    const list = this.data[table];
    const i = list.findIndex((r) => r.id === id);
    const before = list[i];
    if (i >= 0) list.splice(i, 1);
    this.emit();
    try { await this.adapter.remove(table, id); } catch (e) { if (before) list.splice(i, 0, before); this.emit(); throw e; }
  }

  async createHousehold(name, myName, withDefaults = true) {
    const hid = await this.adapter.createHousehold(name, myName);
    await this.refreshHouseholds();
    await this.open(hid);
    if (withDefaults) {
      const areaIds = [];
      let s = 0;
      for (const a of DEFAULT_AREAS) {
        const area = await this.save('areas', { name: a.name, emoji: a.emoji, sort: s++ });
        areaIds.push(area.id);
        let cs = 0;
        for (const [n, e] of a.cats) await this.save('categories', { area_id: area.id, name: n, emoji: e, sort: cs++ });
      }
      const me = this.me;
      if (me) await this.save('members', { ...me, area_ids: areaIds });
    }
    return hid;
  }

  /** Fällige Termine wiederkehrender Ausgaben als normale Ausgaben anlegen. */
  async materializeRecurring() {
    const today = isoDate(new Date());
    const masters = this.data.expenses.filter((e) => e.recur && !e.recur_parent);
    let created = 0;
    for (const m of masters) {
      const have = new Set(this.data.expenses.filter((e) => e.recur_parent === m.id).map((e) => e.date));
      const due = dueOccurrences(m.date, m.recur, today).filter((d) => !have.has(d));
      if (!due.length) continue;
      let rate = Number(m.rate) || 1;
      if (m.currency !== 'EUR') { try { rate = (await getRate(m.currency)).rate; } catch { /* letzter Kurs */ } }
      for (const date of due) {
        const row = pick('expenses', {
          ...m, id: uid(), date, recur: null, recur_parent: m.id, rate,
          amount_eur: toCents(Number(m.amount) * rate) / 100,
        });
        await this.adapter.insertIfMissing('expenses', row);
        created++;
      }
    }
    if (created) await this.reload();
  }

  exportJson() {
    return JSON.stringify({ app: 'haushaltskasse', version: 1, household: this.household, ...this.data }, null, 2);
  }

  /** Import einer Export-Datei als neuer Haushalt (IDs werden neu vergeben). */
  async importJson(text, myName) {
    const d = JSON.parse(text);
    if (d.app !== 'haushaltskasse') throw new Error('Das ist keine Haushaltskasse-Datei.');
    const hid = await this.createHousehold((d.household?.name || 'Import') + ' (Import)', myName, false);
    const map = new Map();
    const nid = (old) => { if (!old) return old; if (!map.has(old)) map.set(old, uid()); return map.get(old); };
    // eigene Person = erste Person der Datei
    const firstMember = d.members?.[0];
    if (firstMember && this.me) map.set(firstMember.id, this.me.id);
    for (const a of d.areas || []) await this.save('areas', { ...a, id: nid(a.id) });
    for (const c of d.categories || []) await this.save('categories', { ...c, id: nid(c.id), area_id: nid(c.area_id) });
    for (const m of d.members || []) {
      const row = { ...m, id: nid(m.id), area_ids: (m.area_ids || []).map(nid) };
      if (row.id === this.me?.id) { row.role = 'admin'; row.name = this.me.name; }
      else row.role = 'member';
      await this.save('members', row);
    }
    const exps = [...(d.expenses || [])].sort((a, b) => (a.recur_parent ? 1 : 0) - (b.recur_parent ? 1 : 0));
    for (const e of exps) {
      const splits = Object.fromEntries(Object.entries(e.splits || {}).map(([k, v]) => [nid(k), v]));
      await this.save('expenses', { ...e, id: nid(e.id), category_id: nid(e.category_id), payer_id: nid(e.payer_id), recur_parent: nid(e.recur_parent), splits });
    }
    for (const s of d.settlements || []) await this.save('settlements', { ...s, id: nid(s.id), from_id: nid(s.from_id), to_id: nid(s.to_id), area_id: nid(s.area_id) });
    for (const w of d.maintenance || []) {
      await this.save('maintenance', { ...w, id: nid(w.id), area_id: nid(w.area_id), events: (w.events || []).map((ev) => ({ ...ev, expense_id: nid(ev.expense_id) })) });
    }
    await this.reload();
    return hid;
  }
}
