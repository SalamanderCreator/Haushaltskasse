import test from 'node:test';
import assert from 'node:assert/strict';
import { fuelSegments, fuelSummary, isFuelCategory, lastOdometer } from '../fuel.js';

const e = (date, liters, odometer, amount_eur = 0) => ({ id: date + liters, date, liters, odometer, amount_eur });

test('alte Tankungen ohne Liter/km werden ignoriert, Verbrauch km zu km', () => {
  const segs = fuelSegments([
    { date: '2026-11-01', amount_eur: 80 }, // vor Beginn der Eintragungen
    e('2026-12-02', 40, 100000, 70),
    e('2026-12-10', 50, 100600, 85),
  ]);
  assert.equal(segs.length, 1);
  assert.equal(segs[0].km, 600);
  assert.equal(segs[0].liters, 50);
  assert.ok(Math.abs(segs[0].per100 - 8.3333) < 0.001);
  assert.equal(segs[0].cents, 8500);
});

test('Tankung ohne km-Stand wird bis zum nächsten km-Stand mitgerechnet', () => {
  const segs = fuelSegments([e('2026-12-02', 40, 100000), e('2026-12-05', 30, null, 50), e('2026-12-09', 25, 100700, 40)]);
  assert.equal(segs.length, 1);
  assert.equal(segs[0].liters, 55);
  assert.equal(segs[0].fills, 2);
  assert.ok(Math.abs(segs[0].per100 - (55 / 700) * 100) < 1e-9);
  assert.equal(segs[0].cents, 9000);
});

test('fehlende Liter oder falscher km-Stand werden markiert', () => {
  const segs = fuelSegments([e('2026-12-02', 40, 100000), e('2026-12-05', null, 100500), e('2026-12-09', 20, 100400)]);
  assert.equal(segs[0].per100, null); assert.match(segs[0].error, /Liter/);
  assert.equal(segs[1].per100, null); assert.match(segs[1].error, /größer/);
  assert.equal(fuelSummary(segs).per100, null);
});

test('Zusammenfassung und Hilfen', () => {
  const s = fuelSummary(fuelSegments([e('2026-12-02', 40, 1000, 60), e('2026-12-09', 45, 1500, 72), e('2026-12-20', 55, 2000, 88)]));
  assert.equal(s.km, 1000); assert.equal(s.liters, 100); assert.equal(s.per100, 10); assert.equal(s.cost100, 16);
  assert.equal(lastOdometer([e('2026-12-02', 40, 1000), e('2026-12-09', 45, 1500)]).odometer, 1500);
  assert.ok(isFuelCategory({ name: 'Tanken' })); assert.ok(!isFuelCategory({ name: 'Maut' }));
});
