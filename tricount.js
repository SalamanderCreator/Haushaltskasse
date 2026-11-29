// Import von Tricount-Exporten (CSV: date,type,description,category,paid_by,total,<Person>,<Person>,...)

/** Einfacher CSV-Parser mit Anführungszeichen. */
export function parseCsv(text) {
  text = text.replace(/^﻿/, '');
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

const FIXED = ['date', 'type', 'description', 'category', 'paid_by', 'total'];
/** Zeilen dieses Typs sind Geldtransfers: paid_by = wer zahlt, die Personenspalte mit dem Betrag = wer bekommt. */
export const TRANSFER_TYPES = /^(transfer|money.?transfer|reimbursement|balance|geldtransfer|ausgleich)$/i;

/** Tricount-Standardkategorien → Vorschlag für Name und Symbol */
export const TRICOUNT_CODES = {
  GROCERIES: ['Lebensmittel', '🛒'],
  FOOD_AND_DRINK: ['Restaurant', '🍽️'],
  ENTERTAINMENT: ['Freizeit', '🎭'],
  TRAVEL: ['Unterkunft', '🏨'],
  SHOPPING: ['Shopping', '🛍️'],
  TRANSPORT: ['Transport', '🚆'],
  RENT_AND_UTILITIES: ['Nebenkosten', '💡'],
  INSURANCE: ['Versicherung', '🛡️'],
  HEALTHCARE: ['Gesundheit', '💊'],
  HEALTH: ['Gesundheit', '💊'],
  ACCOMMODATION: ['Unterkunft', '🏨'],
  OTHER: ['Sonstiges', '📦'],
  UNCATEGORIZED: ['Sonstiges', '📦'],
};

/** Stichwörter für nicht kategorisierte Einträge → Kategoriename */
export const KEYWORD_RULES = [
  [/\b(lidl|aldi|e?spar|eurospar|netto|rewe|edeka|kaufland|billa|hofer|penny|konzum|mercator|coop|migros|nah und gut|mega)\b|einkauf|lebensmittel|kuchen/i, 'Lebensmittel'],
  [/tanken|diesel|benzin/i, 'Tanken'],
  [/maut|vignette/i, 'Maut'],
  [/parkpl|stellpl/i, 'Stellplätze'],
  [/lieferando|eisbecher|\beis\b|pommes|restaurant|pizza|döner|cafe|café/i, 'Restaurant'],
  [/versicherung|kfz.?steuer/i, 'Versicherung'],
];

const norm = (s) => String(s || '').toLowerCase().replace(/ä/g, 'a').replace(/ö/g, 'o').replace(/ü/g, 'u').replace(/ß/g, 'ss').replace(/[^a-z0-9]/g, '');

/** Sind zwei Kategorienamen „gleich genug“? (Elektro ~ Elektronik, Stellplatz ~ Stellplätze) */
export function similarName(a, b) {
  const x = norm(a), y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const n = Math.min(6, x.length, y.length);
  return n >= 5 && x.slice(0, n) === y.slice(0, n);
}

/** Tricount-Kategoriefeld in Name + Emoji zerlegen ("Möbel 🛏️" → ["Möbel","🛏️"]). */
export function splitCategory(raw) {
  if (TRICOUNT_CODES[raw]) return [...TRICOUNT_CODES[raw]];
  const m = String(raw).match(/^(.*?)\s*((?:\p{Extended_Pictographic}|\p{Regional_Indicator})[️‍\p{Extended_Pictographic}]*)\s*$/u);
  if (m && m[1]) return [m[1].trim(), m[2]];
  return [String(raw).trim() || 'Sonstiges', '🏷️'];
}

const num = (s) => (s === undefined || s === null || String(s).trim() === '' ? null : Number(String(s).replace(',', '.')));

/** CSV lesen und auswerten. */
export function readTricount(text) {
  const rows = parseCsv(text);
  if (!rows.length) throw new Error('Die Datei ist leer.');
  const head = rows[0].map((h) => h.trim());
  for (const f of FIXED) if (!head.includes(f)) throw new Error(`Das sieht nicht nach einem Tricount-Export aus (Spalte „${f}“ fehlt).`);
  const people = head.filter((h) => !FIXED.includes(h) && h);
  const idx = Object.fromEntries(head.map((h, i) => [h, i]));
  const entries = rows.slice(1).map((r) => {
    const get = (k) => (r[idx[k]] ?? '').trim();
    const shares = {};
    for (const p of people) { const v = num(get(p)); if (v) shares[p] = v; }
    return { date: get('date'), type: get('type'), description: get('description'), category: get('category') || 'UNCATEGORIZED', paid_by: get('paid_by'), total: num(get('total')) || 0, shares };
  }).filter((e) => /^\d{4}-\d{2}-\d{2}$/.test(e.date));
  for (const e of entries) e.isTransfer = TRANSFER_TYPES.test(e.type);
  const categories = {};
  for (const e of entries) if (!e.isTransfer) categories[e.category] = (categories[e.category] || 0) + 1;
  return { people, entries, categories };
}
