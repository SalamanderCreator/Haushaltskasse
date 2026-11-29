// Wechselkurse: Euro pro Einheit der Fremdwährung.
// Quelle 1: Frankfurter (EZB-Kurse), Quelle 2 (mehr Währungen): open.er-api.com. Beide kostenlos, ohne Schlüssel.

const CACHE_KEY = 'hk-fx-cache-v1';
const MAX_AGE = 6 * 60 * 60 * 1000; // 6 Stunden

export const CURRENCIES = [
  ['EUR', 'Euro'], ['USD', 'US-Dollar'], ['GBP', 'Britisches Pfund'], ['CHF', 'Schweizer Franken'],
  ['SEK', 'Schwedische Krone'], ['NOK', 'Norwegische Krone'], ['DKK', 'Dänische Krone'], ['ISK', 'Isländische Krone'],
  ['PLN', 'Polnischer Złoty'], ['CZK', 'Tschechische Krone'], ['HUF', 'Ungarischer Forint'], ['RON', 'Rumänischer Leu'],
  ['BGN', 'Bulgarischer Lew'], ['RSD', 'Serbischer Dinar'], ['BAM', 'Bosnische Mark'], ['MKD', 'Mazedonischer Denar'],
  ['ALL', 'Albanischer Lek'], ['TRY', 'Türkische Lira'], ['GEL', 'Georgischer Lari'], ['MAD', 'Marokkanischer Dirham'],
  ['TND', 'Tunesischer Dinar'], ['EGP', 'Ägyptisches Pfund'], ['AED', 'VAE-Dirham'], ['CAD', 'Kanadischer Dollar'],
  ['MXN', 'Mexikanischer Peso'], ['BRL', 'Brasilianischer Real'], ['AUD', 'Australischer Dollar'], ['NZD', 'Neuseeland-Dollar'],
  ['JPY', 'Japanischer Yen'], ['CNY', 'Chinesischer Yuan'], ['THB', 'Thailändischer Baht'], ['VND', 'Vietnamesischer Dong'],
  ['IDR', 'Indonesische Rupiah'], ['INR', 'Indische Rupie'], ['ZAR', 'Südafrikanischer Rand'], ['UAH', 'Ukrainische Hrywnja'],
];

function readCache() {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY)) || {}; } catch { return {}; }
}
function writeCache(c) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(c)); } catch { /* egal */ }
}

async function fetchJson(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { clearTimeout(t); }
}

/** Liefert { rate, source, date } – rate = Euro pro 1 Einheit `cur`. */
export async function getRate(cur) {
  cur = (cur || 'EUR').toUpperCase();
  if (cur === 'EUR') return { rate: 1, source: 'fix', date: null };
  const cache = readCache();
  const hit = cache[cur];
  if (hit && Date.now() - hit.at < MAX_AGE) return hit;
  let res = null;
  try {
    const j = await fetchJson(`https://api.frankfurter.dev/v1/latest?base=EUR&symbols=${cur}`);
    if (j.rates && j.rates[cur]) res = { rate: 1 / j.rates[cur], source: 'EZB (Frankfurter)', date: j.date };
  } catch { /* nächste Quelle */ }
  if (!res) {
    try {
      const j = await fetchJson('https://open.er-api.com/v6/latest/EUR');
      if (j.rates && j.rates[cur]) {
        res = { rate: 1 / j.rates[cur], source: 'open.er-api.com', date: (j.time_last_update_utc || '').slice(5, 16) };
      }
    } catch { /* offline */ }
  }
  if (!res) {
    if (hit) return { ...hit, stale: true };
    throw new Error('Kein Kurs verfügbar (offline?). Bitte Kurs von Hand eintragen.');
  }
  res.at = Date.now();
  cache[cur] = res;
  writeCache(cache);
  return res;
}
