import test from 'node:test';
import assert from 'node:assert/strict';
import { addMonths, maintStatus, expenseMonths, isRepairCategory, remindDate, icsFor, lastEvent } from '../maint.js';

test('addMonths kappt das Monatsende', () => {
  assert.equal(addMonths('2025-01-31', 1), '2025-02-28');
  assert.equal(addMonths('2024-01-31', 1), '2024-02-29');
  assert.equal(addMonths('2025-03-15', 24), '2027-03-15');
  assert.equal(addMonths('2025-03-15', -1), '2025-02-15');
  assert.equal(remindDate('2027-03-31'), '2027-02-28');
});

test('Status: offen, ok, bald fällig, überfällig', () => {
  const t = '2026-11-30';
  assert.equal(maintStatus({ events: [] }, t).state, 'open');
  assert.equal(maintStatus({ events: [{ date: '2025-01-01', due: '2027-01-01' }] }, t).state, 'ok');
  assert.equal(maintStatus({ events: [{ date: '2024-12-20', due: '2026-12-20' }] }, t).state, 'soon');
  const o = maintStatus({ events: [{ date: '2024-11-01', due: '2026-11-01' }] }, t);
  assert.equal(o.state, 'overdue'); assert.equal(o.days, -29);
});

test('neuester Eintrag zählt (Verlängerung nach Prüfung)', () => {
  const w = { events: [{ id: 'a', date: '2022-05-01', due: '2028-05-01' }, { id: 'b', date: '2026-11-30', due: '2027-11-30', kind: 'extend' }] };
  assert.equal(lastEvent(w).id, 'b');
  assert.equal(maintStatus(w, '2026-11-30').due, '2027-11-30');
});

test('Laufzeit aus Verteilzeitraum, sonst Intervall', () => {
  assert.equal(expenseMonths({ spread_months: 48 }, 72), 48);
  assert.equal(expenseMonths({ spread_months: null }, 24), 24);
  assert.equal(expenseMonths({ spread_months: 1 }, 12), 12);
  assert.ok(isRepairCategory({ name: 'Reparatur' }));
  assert.ok(!isRepairCategory({ name: 'Tanken' }));
});

test('Kalenderdatei mit Erinnerung 30 Tage vorher', () => {
  const ics = icsFor([{ id: 'x', name: 'TÜV', emoji: '🛡️', due: '2027-03-15' }], new Date('2026-11-30T10:00:00Z'));
  assert.match(ics, /DTSTART;VALUE=DATE:20270315/);
  assert.match(ics, /DTEND;VALUE=DATE:20270316/);
  assert.match(ics, /TRIGGER:-P30D/);
  assert.match(ics, /SUMMARY:🛡️ TÜV fällig/);
});
