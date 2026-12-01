// Supabase Edge Function "wartung-push": schickt Push-Erinnerungen 1 Monat vor Ablauf einer Wartung.
// Wird täglich per Cron aufgerufen (supabase/cron-push.sql). Die App ruft sie auch auf, um den
// öffentlichen Schlüssel zu holen ({ action: 'key' }) und eine Test-Nachricht zu schicken ({ action: 'test', endpoint }).
// Einstellungen: "Verify JWT" ausschalten. Mehrfache Aufrufe schaden nicht, jede Erinnerung geht nur einmal raus.
import { createClient } from 'npm:@supabase/supabase-js@2.80.0';
import webpush from 'npm:web-push@3.6.7';

const APP_URL = 'https://salamandercreator.github.io/Haushaltskasse/';
const WARN_DAYS = 30;
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

// ---------- Rechenlogik (wie maint.js in der App) ----------
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
export function addMonths(s, n) {
  const d = parse(s);
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + Number(n), 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d.getUTCDate(), last));
  return iso(t);
}
const days = (a, b) => Math.round((parse(b) - parse(a)) / 86400000);
const fmt = (s) => `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)}`;
const isRepair = (name) => /reparatur|wartung|werkstatt|inspektion|tüv|reifen/i.test(name || '');

function dueOf(item) {
  const ev = (item.events || []).map((e, i) => ({ ...e, i })).sort((a, b) => b.date.localeCompare(a.date) || b.i - a.i)[0];
  return ev?.due || null;
}

/** Alle Wartungen (inkl. Reparaturen mit Verteilzeitraum ohne Zuordnung), die in ≤ 30 Tagen fällig oder überfällig sind. */
export function dueItems({ maintenance, expenses, categories }, today) {
  const linked = new Set(maintenance.flatMap((w) => (w.events || []).map((e) => e.expense_id).filter(Boolean)));
  const catById = new Map(categories.map((c) => [c.id, c]));
  const items = maintenance.map((w) => ({ key: w.id, household_id: w.household_id, area_id: w.area_id, name: w.name, emoji: w.emoji, due: dueOf(w) }));
  for (const e of expenses) {
    const cat = catById.get(e.category_id);
    if (e.recur || linked.has(e.id) || !(Number(e.spread_months) > 1) || !isRepair(cat?.name)) continue;
    items.push({ key: e.id, household_id: e.household_id, area_id: cat.area_id, name: e.title || cat.name, emoji: cat.emoji, due: addMonths(e.date, Number(e.spread_months)) });
  }
  return items.filter((w) => w.due && days(today, w.due) <= WARN_DAYS).map((w) => ({ ...w, days: days(today, w.due) }));
}

/** Wer bekommt welche Erinnerung? Personen des Haushalts, die den Bereich sehen dürfen. */
export function plan(items, members, subs, sent) {
  const done = new Set(sent.map((s) => `${s.item_key}|${s.due}|${s.user_id}`));
  const out = [];
  for (const w of items) {
    const users = members.filter((m) => m.household_id === w.household_id && m.user_id && (m.role === 'admin' || !w.area_id || (m.area_ids || []).includes(w.area_id))).map((m) => m.user_id);
    for (const uid of new Set(users)) {
      if (done.has(`${w.key}|${w.due}|${uid}`)) continue;
      const mySubs = subs.filter((s) => s.user_id === uid);
      if (mySubs.length) out.push({ item: w, user_id: uid, subs: mySubs });
    }
  }
  return out;
}

export function message(w) {
  const body = w.days < 0 ? `War fällig am ${fmt(w.due)}.` : w.days === 0 ? 'Heute fällig.' : `Läuft am ${fmt(w.due)} ab (in ${w.days} Tagen).`;
  return { title: `${w.emoji || '🔧'} ${w.name}`, body, tag: `${w.key}|${w.due}`, url: APP_URL };
}

// ---------- Versand ----------
async function keys(sb) {
  const { data } = await sb.from('push_config').select('public_key, private_key').eq('id', 1).maybeSingle();
  if (data) return data;
  const k = webpush.generateVAPIDKeys();
  await sb.from('push_config').upsert({ id: 1, public_key: k.publicKey, private_key: k.privateKey }, { onConflict: 'id', ignoreDuplicates: true });
  const again = await sb.from('push_config').select('public_key, private_key').eq('id', 1).single();
  if (again.error) throw new Error(again.error.message);
  return again.data;
}

async function send(sb, sub, payload) {
  try {
    await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), { TTL: 86400 });
    return true;
  } catch (err) {
    // Gerät abgemeldet oder App gelöscht: Abo entfernen
    if (err?.statusCode === 404 || err?.statusCode === 410) await sb.from('push_subs').delete().eq('id', sub.id);
    else console.error('Push fehlgeschlagen', err?.statusCode, err?.body || err?.message);
    return false;
  }
}

async function all(query) {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data;
}

if (typeof Deno !== 'undefined') Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const sb = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'), { db: { schema: 'haushalt' }, auth: { persistSession: false } });
    let body = {};
    try { body = await req.json(); } catch { /* leer */ }
    const k = await keys(sb);
    if (body.action === 'key') return json({ publicKey: k.public_key });
    webpush.setVapidDetails(APP_URL, k.public_key, k.private_key);

    if (body.action === 'test') {
      const subs = await all(sb.from('push_subs').select('*').eq('endpoint', String(body.endpoint || '')));
      if (!subs.length) return json({ ok: false, error: 'Dieses Gerät ist nicht angemeldet.' }, 404);
      const ok = await send(sb, subs[0], { title: '🔧 Haushaltskasse', body: 'Test: Push-Erinnerungen funktionieren ✓', tag: 'test', url: APP_URL });
      return json({ ok });
    }

    const today = iso(new Date());
    const [maintenance, expenses, categories, members, subs, sent] = await Promise.all([
      all(sb.from('maintenance').select('id, household_id, area_id, name, emoji, events')),
      all(sb.from('expenses').select('id, household_id, category_id, title, date, spread_months, recur').gt('spread_months', 1)),
      all(sb.from('categories').select('id, area_id, name, emoji')),
      all(sb.from('members').select('household_id, user_id, role, area_ids').not('user_id', 'is', null)),
      all(sb.from('push_subs').select('*')),
      all(sb.from('push_sent').select('item_key, due, user_id').gte('due', addMonths(today, -24))),
    ]);
    const todo = plan(dueItems({ maintenance, expenses, categories }, today), members, subs, sent);
    let delivered = 0;
    for (const t of todo) {
      const results = await Promise.all(t.subs.map((s) => send(sb, s, message(t.item))));
      if (results.some(Boolean)) {
        delivered++;
        await sb.from('push_sent').upsert({ item_key: t.item.key, due: t.item.due, user_id: t.user_id }, { onConflict: 'item_key,due,user_id', ignoreDuplicates: true });
      }
    }
    return json({ ok: true, today, reminders: todo.length, delivered });
  } catch (err) {
    console.error(err);
    return json({ ok: false, error: String(err?.message || err) }, 500);
  }
});
