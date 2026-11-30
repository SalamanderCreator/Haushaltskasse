// Wartungsintervalle (z. B. Camper): reine Rechenlogik ohne Oberfläche.
import { isoDate, parseIso } from './calc.js';

export const WARN_DAYS = 30; // Erinnerung 1 Monat vor Ablauf

/** Datum + n Monate (Monatsende wird gekappt: 31.01. + 1 = 28./29.02.). */
export function addMonths(iso, n) {
  const d = parseIso(iso);
  const day = d.getDate();
  const t = new Date(d.getFullYear(), d.getMonth() + Number(n), 1);
  const last = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate();
  t.setDate(Math.min(day, last));
  return isoDate(t);
}

export const daysBetween = (a, b) => Math.round((parseIso(b) - parseIso(a)) / 86400000);

/** Kategorien, deren Ausgaben automatisch zur Wartung zählen. */
export const isRepairCategory = (cat) => /reparatur|wartung|werkstatt|inspektion|tüv|reifen/i.test(cat?.name || '');

/** Laufzeit einer Ausgabe für die Wartung: Verteilzeitraum, sonst das Intervall des Eintrags. */
export const expenseMonths = (exp, fallback) => (Number(exp?.spread_months) > 1 ? Number(exp.spread_months) : Number(fallback) || 12);

/** Letzter gültiger Eintrag (Erledigung, Prüfung, zugeordnete Ausgabe) – der mit dem jüngsten Datum, bei Gleichstand der zuletzt angelegte. */
export function lastEvent(item) {
  const ev = (item.events || []).map((e, i) => ({ ...e, i }));
  ev.sort((a, b) => b.date.localeCompare(a.date) || b.i - a.i);
  return ev[0] || null;
}

/** Status: open (noch kein Datum), overdue, soon (≤ 30 Tage), ok. */
export function maintStatus(item, todayIso) {
  const last = lastEvent(item);
  if (!last || !last.due) return { state: 'open', last, due: null, days: null };
  const days = daysBetween(todayIso, last.due);
  return { state: days < 0 ? 'overdue' : days <= WARN_DAYS ? 'soon' : 'ok', last, due: last.due, days };
}

/** Termin der Erinnerung (1 Monat vor Ablauf). */
export const remindDate = (due) => addMonths(due, -1);

/** Typische Wartungsintervalle am Camper, die Service und TÜV nicht ohnehin abdecken. */
export const MAINT_PRESETS = [
  { name: 'TÜV / Hauptuntersuchung', emoji: '🛡️', months: 24, note: 'Startdatum = letzter TÜV.' },
  { name: 'Gasprüfung (G 607)', emoji: '🔥', months: 24, note: 'Oft zusammen mit dem TÜV, aber eigene Plakette.' },
  { name: 'Inspektion / Service', emoji: '🔧', months: 12, note: 'Laut Serviceheft, oft auch nach Kilometern.' },
  { name: 'Reifen (Alter)', emoji: '🛞', months: 72, note: 'Spätestens nach 6 Jahren tauschen (DOT-Nummer), ab 4 Jahren jährlich prüfen. Ersatzrad nicht vergessen.' },
  { name: 'Gasschläuche tauschen', emoji: '🧯', months: 60, note: 'Herstelldatum steht auf dem Schlauch, spätestens nach 10 Jahren.' },
  { name: 'Gasdruckregler tauschen', emoji: '⏲️', months: 120, note: 'Empfehlung: alle 10 Jahre.' },
  { name: 'Dichtigkeitsprüfung Aufbau', emoji: '💧', months: 12, note: 'Feuchtigkeit messen, Fugen, Dachfenster und Dachluken prüfen. Bei Herstellergarantie Pflicht.' },
  { name: 'Heizung / Boiler warten', emoji: '♨️', months: 24, note: 'Z. B. Truma: Abgasrohr, Brenner, Sicherheitsventil.' },
  { name: 'Frischwasser desinfizieren', emoji: '🚰', months: 12, note: 'Tank und Leitungen reinigen, Wasserfilter tauschen.' },
  { name: 'Aufbaubatterie prüfen', emoji: '🔋', months: 12, note: 'Kapazität, Pole, Ladegerät. AGM/Gel hält etwa 5–8 Jahre.' },
  { name: 'Feuerlöscher prüfen', emoji: '🧯', months: 24, note: 'Prüfung alle 2 Jahre durch Fachbetrieb.' },
  { name: 'Rauch- und CO-Melder', emoji: '🚨', months: 12, note: 'Testen, Batterie tauschen. Gerät nach 10 Jahren ersetzen.' },
  { name: 'Toilette: Dichtungen pflegen', emoji: '🚽', months: 12, note: 'Schieberdichtung mit Pflegespray behandeln.' },
  { name: 'Verbandkasten', emoji: '🩹', months: 48, note: 'Haltbarkeitsdatum steht auf der Packung.' },
];

/** Kalenderdatei (.ics) mit Erinnerung 30 Tage vorher. */
export function icsFor(items, stamp = new Date()) {
  const d = (iso) => iso.replace(/-/g, '');
  const esc = (s) => String(s || '').replace(/[\\;,]/g, (c) => '\\' + c).replace(/\n/g, '\\n');
  const now = stamp.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Haushaltskasse//Wartung//DE', 'CALSCALE:GREGORIAN'];
  for (const it of items) {
    if (!it.due) continue;
    const end = isoDate(new Date(parseIso(it.due).getTime() + 86400000));
    lines.push('BEGIN:VEVENT', `UID:${it.id}-${d(it.due)}@haushaltskasse`, `DTSTAMP:${now}`,
      `DTSTART;VALUE=DATE:${d(it.due)}`, `DTEND;VALUE=DATE:${d(end)}`,
      `SUMMARY:${esc(`${it.emoji || '🔧'} ${it.name} fällig`)}`, `DESCRIPTION:${esc(it.note || 'Wartung aus der Haushaltskasse')}`,
      'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(`${it.name} läuft in einem Monat ab`)}`, 'TRIGGER:-P30D', 'END:VALARM',
      'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}
