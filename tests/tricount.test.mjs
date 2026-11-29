import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, readTricount, splitCategory, similarName } from '../tricount.js';

test('CSV mit Anführungszeichen', () => {
  assert.deepEqual(parseCsv('a,b\n"x, y","He said ""hi"""\n'), [['a', 'b'], ['x, y', 'He said "hi"']]);
});

test('Tricount-Export lesen', () => {
  const t = readTricount('date,type,description,category,paid_by,total,Marisa,Martin\n2026-11-28,expense,"Tanken 65,15 Liter",Tanken ⛽,Martin,108.46,54.23,54.23\n2026-03-11,expense,Amazon,UNCATEGORIZED,Martin,138.26,138.26,\n');
  assert.deepEqual(t.people, ['Marisa', 'Martin']);
  assert.equal(t.entries[0].description, 'Tanken 65,15 Liter');
  assert.deepEqual(t.entries[1].shares, { Marisa: 138.26 });
});

test('Kategorien zuordnen', () => {
  assert.deepEqual(splitCategory('Möbel 🛏️'), ['Möbel', '🛏️']);
  assert.deepEqual(splitCategory('GROCERIES'), ['Lebensmittel', '🛒']);
  assert.ok(similarName('Elektro', 'Elektronik'));
  assert.ok(similarName('Stellplatz', 'Stellplätze'));
  assert.ok(!similarName('Marisa', 'Martin'));
});
