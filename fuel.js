// Tanken: Liter, Kilometerstand und Verbrauch.
// Verbrauch von Kilometerstand zu Kilometerstand: Alle Liter, die danach bis einschließlich zur nächsten
// Tankung mit Kilometerstand getankt wurden, zählen für diese Strecke (Tankungen ohne km-Stand werden mitgerechnet).

export const isFuelCategory = (cat) => /tank|sprit|diesel|benzin|kraftstoff/i.test(cat?.name || '');

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const order = (a, b) => a.date.localeCompare(b.date) || String(a.created_at || '').localeCompare(String(b.created_at || ''));

/** Strecken zwischen zwei Kilometerständen mit Litern, Kosten und Verbrauch. */
export function fuelSegments(entries) {
  const list = entries.filter((e) => num(e.odometer) !== null || num(e.liters) !== null).slice().sort(order);
  const segs = [];
  let start = null, liters = 0, cents = 0, count = 0, missing = false;
  for (const e of list) {
    const km = num(e.odometer), l = num(e.liters);
    if (start) {
      if (l === null || !(l > 0)) missing = true; else liters += l;
      cents += Math.round(Number(e.amount_eur || 0) * 100);
      count++;
    }
    if (km === null) continue;
    if (start) {
      const dist = km - num(start.odometer);
      segs.push({
        from: start.date, to: e.date, kmFrom: num(start.odometer), kmTo: km, km: dist, liters: Math.round(liters * 100) / 100, cents, fills: count,
        per100: dist > 0 && !missing ? (liters / dist) * 100 : null, cost100: dist > 0 ? (cents / dist) * 100 : null,
        error: dist <= 0 ? 'Kilometerstand nicht größer als vorher' : missing ? 'Liter fehlen bei einer Tankung' : null,
      });
    }
    start = e; liters = 0; cents = 0; count = 0; missing = false;
  }
  return segs;
}

/** Zusammenfassung über alle gültigen Strecken. */
export function fuelSummary(segs) {
  const ok = segs.filter((s) => s.per100 !== null);
  const km = ok.reduce((a, s) => a + s.km, 0), liters = ok.reduce((a, s) => a + s.liters, 0), cents = ok.reduce((a, s) => a + s.cents, 0);
  return { km, liters, cents, per100: km ? (liters / km) * 100 : null, cost100: km ? cents / km : null, perLiter: liters ? cents / 100 / liters : null };
}

/** Letzter bekannter Kilometerstand vor/an einem Datum (für Hinweise im Formular). */
export function lastOdometer(entries, exceptId) {
  return entries.filter((e) => e.id !== exceptId && num(e.odometer) !== null).sort(order).at(-1) || null;
}
