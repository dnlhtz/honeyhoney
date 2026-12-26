import { expect, test } from 'vitest';
import { balances, newestFirst, overlay, settle, splitByWeight, toCsv, totals, type Entry, type Member } from '../src/core.ts';

const member = (id: string): Member => ({ id, group_id: 'g', name: id.toUpperCase(), user_id: null, weight: 1 });
const abc = ['a', 'b', 'c'].map(member);
const entry = (e: Partial<Entry>): Entry => ({
  id: 'x', group_id: 'g', kind: 'ausgabe', title: 'Test', amount: 1000, date: '2026-12-26', payer_id: 'a', mode: 'anteile',
  shares: [{ member: 'a', amount: 500 }, { member: 'b', amount: 500 }], category: null, note: null, deleted_at: null, ...e,
});
const parts = (...weights: number[]) => weights.map((weight, i) => ({ member: 'abcdef'[i]!, weight }));

test('Die Anteile ergeben immer genau den Betrag', () => {
  for (const amount of [1, 2, 99, 100, 1001, 123_457, 999_999_999]) {
    for (const weights of [[1, 1], [1, 1, 1], [60, 40], [2, 0, 1], [7, 11, 13, 17], [1000, 1]]) {
      for (const seed of ['a', 'b', 'c', 'xyz']) {
        const shares = splitByWeight(amount, parts(...weights), seed);
        expect(shares.reduce((s, p) => s + p.amount, 0)).toBe(amount);
        const total = weights.reduce((s, w) => s + w, 0);
        for (const p of shares) expect(Math.abs(p.amount - (amount * p.weight!) / total)).toBeLessThan(1);
      }
    }
  }
});

test('60 zu 40, abgewählte Personen zahlen nichts, der übrige Cent wandert', () => {
  expect(splitByWeight(10_000, parts(60, 40, 0), 'x')).toEqual([{ member: 'a', amount: 6000, weight: 60 }, { member: 'b', amount: 4000, weight: 40 }]);
  expect(splitByWeight(1000, parts(0, 0), 'x')).toEqual([]);
  expect(new Set(['a', 'b'].map((seed) => splitByWeight(1, parts(1, 1), seed).find((p) => p.amount)?.member))).toEqual(new Set(['a', 'b']));
});

test('Ausgabe, Einnahme und Rückzahlung ändern den Stand in die richtige Richtung', () => {
  const spent = entry({});
  expect([...balances(abc, [spent])]).toEqual([['a', 500], ['b', -500], ['c', 0]]);
  expect([...balances(abc, [entry({ kind: 'einnahme' })])]).toEqual([['a', -500], ['b', 500], ['c', 0]]);
  const paid = entry({ id: 'y', kind: 'ausgleich', payer_id: 'b', amount: 500, shares: [{ member: 'a', amount: 500 }] });
  expect([...balances(abc, [spent, paid]).values()]).toEqual([0, 0, 0]);
  expect([...balances(abc, [entry({ deleted_at: '2026-12-26' })]).values()]).toEqual([0, 0, 0]);
  expect(totals([spent, paid, entry({ id: 'z', kind: 'einnahme', amount: 200, shares: [{ member: 'b', amount: 200 }] })], 'b')).toEqual({ all: 800, mine: 300 });
});

test('Der Ausgleich bringt alle auf null, mit höchstens einer Zahlung weniger als Personen', () => {
  for (const standing of [[500, -500], [1000, -300, -700], [700, -200, 300, -800], [100, 200, -100, -200], [1, 1, -2], [0, 0]]) {
    const map = new Map(standing.map((c, i) => ['abcdef'[i]!, c]));
    const transfers = settle(map);
    expect(transfers.length).toBeLessThanOrEqual(Math.max(0, standing.length - 1));
    for (const t of transfers) {
      expect(t.amount).toBeGreaterThan(0);
      map.set(t.from, map.get(t.from)! + t.amount);
      map.set(t.to, map.get(t.to)! - t.amount);
    }
    expect([...map.values()].every((c) => c === 0)).toBe(true);
  }
  expect(settle(new Map([['a', 100], ['b', 200], ['c', -100], ['d', -200]]))).toHaveLength(2);
});

test('Ungesendetes liegt über dem Stand vom Server und steht oben', () => {
  const server = [entry({ id: '1', updated_at: '2026-12-26T10' }), entry({ id: '2', updated_at: '2026-12-26T09' })];
  const all = overlay(server, [entry({ id: '2', title: 'Neu' })]);
  expect(newestFirst(all).map((e) => [e.id, e.title])).toEqual([['2', 'Neu'], ['1', 'Test']]);
});

test('CSV: eine Spalte je Person, Formeln entschärft', () => {
  const csv = toCsv(abc.slice(0, 2), [entry({ title: '=1+1', note: 'sagt "ja"', category: 'miete' })], () => 'Miete');
  expect(csv.split('\r\n')[1]).toBe(`2026-12-26;"ausgabe";"'=1+1";"Miete";"A";10,00;5,00;5,00;"sagt ""ja"""`);
});
