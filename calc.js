// Reine Rechenfunktionen: Aufteilung, Salden, Ausgleichsvorschläge, Wiederholungen.
// Alle internen Beträge in Cent (ganze Zahlen), um Rundungsfehler zu vermeiden.

export const toCents = (x) => Math.round(Number(x || 0) * 100);
export const fromCents = (c) => c / 100;
/** Auf ganze Cent runden, halbe Cent zur geraden Zahl (wie Tricount: 963,805 → 963,80). */
export const roundHalfEven = (x) => {
  const f = Math.abs(x % 1);
  return (Math.abs(f - 0.5) < 1e-6 ? 2 * Math.round(x / 2) : Math.round(x)) || 0;
};

/** Zahl aus deutscher oder englischer Schreibweise lesen ("1.234,56", "12,5", "12.5"). */
export function parseNum(s) {
  if (s === null || s === undefined) return NaN;
  if (typeof s === 'number') return s;
  let t = String(s).trim().replace(/\s|€/g, '');
  if (!t) return NaN;
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  return Number(t);
}

const isBlank = (v) => v === null || v === undefined || v === '' || Number.isNaN(parseNum(v));

/**
 * Anteile einer Ausgabe berechnen.
 * exp: { amount, rate, amount_eur, split_mode: 'equal'|'percent'|'amount', splits: {memberId: value|null} }
 *  - equal:   alle Teilnehmenden gleich
 *  - percent: eingetragene Prozente fest, der Rest wird gleichmäßig auf die leeren verteilt
 *  - amount:  eingetragene Beträge (in Originalwährung) fest, der Rest gleichmäßig auf die leeren
 * Rückgabe: { ok, error, shares: {memberId: cents (bei gleicher Teilung auch Bruchteile)} }
 */
export function computeShares(exp) {
  // Erstattung / Einnahme (negativer Betrag): wie eine Ausgabe rechnen und das Vorzeichen umdrehen
  if (toCents(exp.amount_eur) < 0) {
    const flip = (v) => (exp.split_mode === 'amount' && !isBlank(v) ? -parseNum(v) : v);
    const r = computeShares({
      ...exp, amount: -Number(exp.amount), amount_eur: -Number(exp.amount_eur),
      splits: Object.fromEntries(Object.entries(exp.splits || {}).map(([k, v]) => [k, flip(v)])),
    });
    for (const k of Object.keys(r.shares)) r.shares[k] = -r.shares[k];
    return r;
  }
  const ids = Object.keys(exp.splits || {});
  const total = toCents(exp.amount_eur);
  const shares = {};
  if (!ids.length) return { ok: false, error: 'Mindestens eine Person muss beteiligt sein.', shares };
  const rate = Number(exp.rate) || 1;
  const open = [];
  let fixed = 0;
  const mode = exp.split_mode || 'equal';
  for (const id of ids) {
    const v = exp.splits[id];
    if (mode === 'equal' || isBlank(v)) { open.push(id); continue; }
    const n = parseNum(v);
    if (n < 0) return { ok: false, error: 'Negative Werte sind nicht erlaubt.', shares };
    const c = mode === 'percent' ? Math.round((total * n) / 100) : Math.round(n * rate * 100);
    shares[id] = c;
    fixed += c;
  }
  let rest = total - fixed;
  if (open.length) {
    if (rest < 0) {
      return { ok: false, error: mode === 'percent' ? 'Die Prozente ergeben mehr als 100 %.' : 'Die Beträge ergeben mehr als die Gesamtsumme.', shares };
    }
    // exakt teilen (Bruchteile von Cent), gerundet wird erst beim Saldo – so wie Tricount
    for (const id of open) shares[id] = rest / open.length;
    return { ok: true, error: null, shares };
  }
  // Alles fest eingetragen: kleine Rundungsdifferenzen (ein paar Cent) auf den größten Anteil
  if (Math.abs(rest) <= ids.length) {
    if (rest !== 0) {
      const biggest = ids.reduce((a, b) => (shares[b] > shares[a] ? b : a));
      shares[biggest] += rest;
    }
    return { ok: true, error: null, shares };
  }
  const diff = fromCents(Math.abs(rest)).toFixed(2).replace('.', ',');
  if (mode === 'percent') {
    const sumPct = ids.reduce((s, id) => s + parseNum(exp.splits[id]), 0);
    return { ok: false, error: `Die Prozente ergeben ${String(Math.round(sumPct * 100) / 100).replace('.', ',')} % statt 100 %.`, shares };
  }
  return { ok: false, error: rest > 0 ? `Es fehlen noch ${diff} € in der Aufteilung.` : `Die Aufteilung ist ${diff} € zu hoch.`, shares };
}

/**
 * Salden je Person in Cent. Positiv = bekommt Geld, negativ = schuldet Geld.
 * settlements: {from_id, to_id, amount_eur} – from hat to direkt bezahlt.
 */
export function computeBalances(memberIds, expenses, settlements) {
  const bal = Object.fromEntries(memberIds.map((id) => [id, 0]));
  const add = (id, c) => { bal[id] = (bal[id] || 0) + c; };
  for (const e of expenses) {
    const { ok, shares } = computeShares(e);
    if (!ok) continue;
    add(e.payer_id, toCents(e.amount_eur));
    for (const [id, c] of Object.entries(shares)) add(id, -c);
  }
  for (const s of settlements) {
    const c = toCents(s.amount_eur);
    add(s.from_id, c);
    add(s.to_id, -c);
  }
  for (const id of Object.keys(bal)) bal[id] = roundHalfEven(bal[id]);
  return bal;
}

/** Möglichst wenige Überweisungen, um alle Salden auszugleichen. */
export function suggestTransfers(bal) {
  const debtors = [], creditors = [];
  for (const [id, c] of Object.entries(bal)) {
    if (c < 0) debtors.push({ id, c: -c });
    else if (c > 0) creditors.push({ id, c });
  }
  debtors.sort((a, b) => b.c - a.c);
  creditors.sort((a, b) => b.c - a.c);
  const out = [];
  let i = 0, j = 0;
  while (i < debtors.length && j < creditors.length) {
    const amt = Math.min(debtors[i].c, creditors[j].c);
    if (amt > 0) out.push({ from: debtors[i].id, to: creditors[j].id, cents: amt });
    debtors[i].c -= amt;
    creditors[j].c -= amt;
    if (debtors[i].c === 0) i++;
    if (creditors[j].c === 0) j++;
  }
  return out;
}

// ---------- Datum & Wiederholung ----------

export const isoDate = (d) => {
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
};
export const parseIso = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };

/**
 * n-ten Termin einer Wiederholung berechnen (n = 0 ist der Starttermin).
 * recur: { every: Zahl, unit: 'day'|'week'|'month'|'year', until?: 'YYYY-MM-DD' }
 * Monatlich am 31. landet in kurzen Monaten auf dem letzten Tag.
 */
export function nthOccurrence(startIso, recur, n) {
  const s = parseIso(startIso);
  const every = Math.max(1, Number(recur.every) || 1);
  if (recur.unit === 'day' || recur.unit === 'week') {
    const days = every * n * (recur.unit === 'week' ? 7 : 1);
    return isoDate(new Date(s.getFullYear(), s.getMonth(), s.getDate() + days));
  }
  const months = every * n * (recur.unit === 'year' ? 12 : 1);
  const target = new Date(s.getFullYear(), s.getMonth() + months, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  return isoDate(new Date(target.getFullYear(), target.getMonth(), Math.min(s.getDate(), lastDay)));
}

/** Alle Termine (ohne Start) bis einschließlich todayIso. */
export function dueOccurrences(startIso, recur, todayIso, max = 500) {
  const out = [];
  for (let n = 1; n <= max; n++) {
    const d = nthOccurrence(startIso, recur, n);
    if (d > todayIso || (recur.until && d > recur.until)) break;
    out.push(d);
  }
  return out;
}

export function recurLabel(recur) {
  if (!recur) return '';
  const e = Number(recur.every) || 1;
  const names = { day: ['täglich', 'Tage'], week: ['wöchentlich', 'Wochen'], month: ['monatlich', 'Monate'], year: ['jährlich', 'Jahre'] };
  const [one, many] = names[recur.unit] || names.month;
  return e === 1 ? one : `alle ${e} ${many}`;
}

/**
 * Verteilung einer Ausgabe auf Monate (nur für die Statistik).
 * e.spread_months = n → je 1/n auf den Buchungsmonat und die n-1 folgenden Monate.
 * Rückgabe: [[ 'YYYY-MM', Anteil ], ...]
 */
export function spreadParts(e) {
  const n = Math.max(1, Math.round(Number(e.spread_months) || 1));
  const [y, m] = e.date.split('-').map(Number);
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(y, m - 1 + i, 1);
    return [`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`, 1 / n];
  });
}
