import test from 'node:test';
import assert from 'node:assert/strict';
import { computeShares, computeBalances, suggestTransfers, parseNum, nthOccurrence, dueOccurrences } from '../calc.js';

test('parseNum', () => {
  assert.equal(parseNum('12,5'), 12.5);
  assert.equal(parseNum('1.234,56'), 1234.56);
  assert.equal(parseNum('12.5'), 12.5);
  assert.ok(Number.isNaN(parseNum('')));
});

test('gleich, Cent-Rest verteilt', () => {
  const r = computeShares({ amount_eur: 10, split_mode: 'equal', splits: { a: null, b: null, c: null } });
  assert.ok(r.ok);
  assert.ok(Object.values(r.shares).every((v) => Math.abs(v - 1000 / 3) < 1e-9));
});

test('Prozent mit Rest auf leere', () => {
  const r = computeShares({ amount_eur: 100, split_mode: 'percent', splits: { a: 50, b: null, c: null } });
  assert.deepEqual(r.shares, { a: 5000, b: 2500, c: 2500 });
});

test('Prozent über 100 ist Fehler', () => {
  assert.equal(computeShares({ amount_eur: 100, split_mode: 'percent', splits: { a: 60, b: 50 } }).ok, false);
  assert.equal(computeShares({ amount_eur: 100, split_mode: 'percent', splits: { a: 60, b: 30 } }).ok, false);
  assert.equal(computeShares({ amount_eur: 100, split_mode: 'percent', splits: { a: 60, b: 40 } }).ok, true);
});

test('Betrag in Fremdwährung, Rest für andere', () => {
  // 100 USD, Kurs 0,9 €/USD = 90 €. a trägt 40 USD = 36 €, Rest 54 € auf b und c
  const r = computeShares({ amount: 100, rate: 0.9, amount_eur: 90, split_mode: 'amount', splits: { a: 40, b: null, c: '' } });
  assert.deepEqual(r.shares, { a: 3600, b: 2700, c: 2700 });
});

test('Betrag zu hoch', () => {
  const r = computeShares({ amount: 50, rate: 1, amount_eur: 50, split_mode: 'amount', splits: { a: 60, b: null } });
  assert.equal(r.ok, false);
});

test('Salden und Ausgleich mit 3 Personen', () => {
  const exps = [
    { amount_eur: 90, payer_id: 'a', split_mode: 'equal', splits: { a: null, b: null, c: null } },
    { amount_eur: 30, payer_id: 'b', split_mode: 'equal', splits: { b: null, c: null } },
  ];
  const bal = computeBalances(['a', 'b', 'c'], exps, []);
  assert.deepEqual(bal, { a: 6000, b: -1500, c: -4500 });
  const t = suggestTransfers(bal);
  assert.equal(t.reduce((s, x) => s + x.cents, 0), 6000);
  const after = computeBalances(['a', 'b', 'c'], exps, t.map((x) => ({ from_id: x.from, to_id: x.to, amount_eur: x.cents / 100 })));
  assert.deepEqual(after, { a: 0, b: 0, c: 0 });
});

test('Wiederholung monatlich am 31.', () => {
  assert.equal(nthOccurrence('2026-01-31', { every: 1, unit: 'month' }, 1), '2026-02-28');
  assert.equal(nthOccurrence('2026-01-31', { every: 1, unit: 'month' }, 2), '2026-03-31');
});

test('Wiederholung alle 4 Wochen und Ende', () => {
  assert.deepEqual(dueOccurrences('2026-10-01', { every: 4, unit: 'week' }, '2026-11-29'), ['2026-10-29', '2026-11-26']);
  assert.deepEqual(dueOccurrences('2026-10-01', { every: 4, unit: 'week', until: '2026-11-01' }, '2026-11-29'), ['2026-10-29']);
});

test('Erstattung (negativer Betrag) mit Beträgen je Person', () => {
  const r = computeShares({ amount: -17.99, rate: 1, amount_eur: -17.99, split_mode: 'amount', splits: { a: -9, b: -8.99 } });
  assert.ok(r.ok);
  assert.deepEqual(r.shares, { a: -900, b: -899 });
  const bal = computeBalances(['a', 'b'], [{ amount_eur: -17.99, payer_id: 'a', rate: 1, amount: -17.99, split_mode: 'amount', splits: { a: -9, b: -8.99 } }], []);
  assert.deepEqual(bal, { a: -899, b: 899 });
});

test('Auf 12 Monate verteilen', async () => {
  const { spreadParts } = await import('../calc.js');
  const p = spreadParts({ date: '2026-03-15', spread_months: 12 });
  assert.equal(p.length, 12);
  assert.equal(p[0][0], '2026-03');
  assert.equal(p[11][0], '2027-02');
  assert.ok(Math.abs(p.reduce((s, [, f]) => s + f, 0) - 1) < 1e-9);
  assert.deepEqual(spreadParts({ date: '2026-03-15' }), [['2026-03', 1]]);
});
