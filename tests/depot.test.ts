import { describe, expect, it } from 'vitest';
import type { Trade } from '../src/core/types.ts';
import { allocation, daily, incomeMonths, metrics, positions, replay, xirr } from '../src/core/depot.ts';
import { exportTrades, importTrades, parseDecimal } from '../src/core/trades.ts';
import { emptyData, reduce } from '../src/core/store.ts';
import { balanceOf } from '../src/core/reports.ts';
import { demoData } from '../src/core/demo.ts';

let n = 0;
const trade = (date: string, kind: Trade['kind'], quantity: number, price: number, over: Partial<Trade> = {}): Trade => {
  const income = kind === 'dividende' || kind === 'zinsen';
  return { id: `t${n++}`, accountId: 'd', date, kind, name: 'Fonds A', asset: 'etf', quantity: income ? 0 : quantity, price: income ? 0 : price, amount: Math.round(quantity * price * 100), fees: 0, taxes: 0, ...over };
};

describe('Depot', () => {
  it('führt den Einstand nach Durchschnittskosten und rechnet Verkäufe ab', () => {
    const trades = [trade('2026-01-10', 'kauf', 10, 100, { fees: 500 }), trade('2026-02-10', 'kauf', 10, 120), trade('2026-03-10', 'verkauf', 5, 130, { fees: 300, taxes: 200 })];
    const { lots, effects } = replay(trades);
    // Einstand 2.205 € für 20 Stück; ein Viertel davon geht mit dem Verkauf.
    expect(lots.get('fonds a')).toMatchObject({ quantity: 15, cost: 165_375 });
    expect(effects[2]).toMatchObject({ held: 20, realized: 65_000 - 300 - 55_125 });
    expect(positions(trades, [], '2026-03-31')).toMatchObject([{ price: 130, priceDate: '2026-03-10', value: 195_000, gain: 29_625 }]);
    expect(positions(trades, [{ key: 'fonds a', date: '2026-03-20', price: 100 }], '2026-03-31')[0]).toMatchObject({ value: 150_000 });
    expect(positions(trades, [], '2026-01-31')[0]).toMatchObject({ quantity: 10, value: 100_000 });
  });

  it('räumt eine ganz verkaufte Position ab und meldet zu viel Verkauftes', () => {
    const parts = [trade('2026-01-10', 'kauf', 0.1, 100), trade('2026-01-11', 'kauf', 0.2, 100), trade('2026-01-12', 'verkauf', 0.3, 110)];
    expect(positions(parts, [], '2026-02-01')).toEqual([]);
    expect(replay(parts).effects[2]!.realized).toBe(300);
    expect(positions([trade('2026-01-12', 'verkauf', 2, 50)], [], '2026-02-01')[0]).toMatchObject({ quantity: -2, cost: 0 });
    // Am selben Tag zählt der Kauf vor dem Verkauf, egal in welcher Reihenfolge er eingetragen wurde.
    expect(positions([trade('2026-01-12', 'verkauf', 2, 50), trade('2026-01-12', 'kauf', 2, 40)], [], '2026-02-01')).toEqual([]);
  });

  it('fasst dasselbe Wertpapier über die ISIN zusammen', () => {
    const isin = 'DE000A0AAAA1';
    const list = positions([trade('2026-01-10', 'kauf', 1, 10, { isin, name: 'Alt' }), trade('2026-01-11', 'kauf', 1, 10, { isin: isin.toLowerCase(), name: 'Neu', accountId: 'e' })], [], '2026-02-01');
    expect(list).toMatchObject([{ name: 'Neu', quantity: 2 }]);
  });

  it('rechnet Rendite zeitgewichtet und aufs eingesetzte Geld', () => {
    const buy = trade('2025-01-01', 'kauf', 10, 100);
    const year = metrics([buy], [{ key: 'fonds a', date: '2026-01-01', price: 110 }], '2025-01-01', '2026-01-01');
    expect(year).toMatchObject({ start: 0, end: 110_000, gain: 10_000, invested: 100_000, open: 10_000 });
    expect(year.twr).toBeCloseTo(0.1, 6);
    expect(year.irr).toBeCloseTo(0.1, 4);
    // Kurs verdoppelt sich, dann kommt viel Geld dazu, dann halbiert er sich: Die Anlage steht bei null, das Geld im Minus.
    const late = [buy, trade('2025-07-01', 'kauf', 90, 200), trade('2025-12-31', 'verkauf', 100, 100)];
    const m = metrics(late, [], '2025-01-01', '2025-12-31');
    expect(m.twr).toBeCloseTo(0, 6);
    expect(m.gain).toBe(-900_000);
    expect(m.realized).toBe(-900_000);
    expect(m.irr).toBeLessThan(-0.5);
  });

  it('zählt Erträge, Gebühren und Steuern in die Rendite', () => {
    const trades = [trade('2025-01-01', 'kauf', 10, 100, { fees: 1000 }), trade('2025-06-01', 'dividende', 10, 5, { taxes: 1000 })];
    const m = metrics(trades, [], '2025-01-01', '2025-12-31');
    expect(m).toMatchObject({ income: 5000, costs: 2000, gain: 3000, invested: 101_000, open: -1000 });
    expect(m.twr).toBeCloseTo((100_000 / 101_000) * 1.04 - 1, 6);
    // Ein späterer Zeitraum beginnt mit dem Wert vom Vortag und kennt den Kauf nicht mehr als Zufluss.
    expect(metrics(trades, [], '2025-05-01', '2025-12-31')).toMatchObject({ start: 100_000, gain: 4000, costs: 1000 });
    expect(metrics(trades, [], '2025-01-01', '2025-01-20').irr).toBeUndefined();
  });

  it('liefert den Wert für jeden Tag', () => {
    const days = daily([trade('2026-01-02', 'kauf', 2, 50), trade('2026-01-04', 'verkauf', 1, 60)], [{ key: 'fonds a', date: '2026-01-03', price: 55 }], '2026-01-01', '2026-01-04');
    expect(days.map((d) => [d.value, d.inflow, d.outflow])).toEqual([[0, 0, 0], [10_000, 10_000, 0], [11_000, 0, 0], [6000, 0, 6000]]);
  });

  it('findet den internen Zinsfuß oder keinen', () => {
    expect(xirr([{ date: '2025-01-01', amount: -1000 }, { date: '2027-01-01', amount: 1210 }])).toBeCloseTo(0.1, 3);
    expect(xirr([{ date: '2025-01-01', amount: -1000 }])).toBeUndefined();
    expect(xirr([])).toBeUndefined();
  });

  it('teilt nach Anlageklasse auf', () => {
    const list = positions([trade('2026-01-10', 'kauf', 3, 100), trade('2026-01-10', 'kauf', 1, 100, { name: 'Aktie B', asset: 'aktie' })], [], '2026-02-01');
    expect(allocation(list)).toEqual([{ asset: 'etf', value: 30_000, share: 0.75 }, { asset: 'aktie', value: 10_000, share: 0.25 }]);
  });

  it('schreibt Ausschüttungen aufs nächste Jahr fort, je Stück mal heutigem Bestand', () => {
    const trades = [
      trade('2025-01-10', 'kauf', 10, 100), trade('2026-03-15', 'dividende', 10, 2), trade('2026-04-01', 'kauf', 10, 100),
      trade('2025-03-01', 'dividende', 10, 1), trade('2026-02-01', 'zinsen', 1, 7, { name: 'Verkauft' }),
    ];
    const rows = incomeMonths(trades, '2026-06-20');
    expect(rows).toHaveLength(24);
    expect([rows[0]!.month, rows.at(-1)!.month]).toEqual(['2025-07', '2027-06']);
    expect(rows.filter((r) => r.received).map((r) => [r.month, r.received])).toEqual([['2026-02', 700], ['2026-03', 2000]]);
    expect(rows.filter((r) => r.expected).map((r) => [r.month, r.expected])).toEqual([['2027-03', 4000]]);
  });

  it('liest und schreibt CSV, ohne beim zweiten Import zu verdoppeln', () => {
    const csv = [
      'Datum;ISIN;Name;Typ;Transaktion;Preis;Anzahl;Gebühren;Steuern;Währung;Wechselkurs',
      '02.01.2026;IE00B4L5Y983;Welt ETF;ETF;Kauf;85,50;1,1696;0,99;0;EUR;1',
      '02.01.2026;IE00B4L5Y983;Welt ETF;ETF;Kauf;85,50;1,1696;0,99;0;EUR;1',
      '03.02.2026;US0378331005;Obst Inc;Aktie;Verkauf;220;2;1;12,30;USD;1,10',
      '04.03.2026;US0378331005;Obst Inc;Aktie;Dividende;0,25;8;;0,53;EUR;',
      '05.03.2026;;Ohne Kurs;Aktie;Kauf;;1;;;EUR;', '06.03.2026;;Fremd;Aktie;Kauf;10;1;;;CHF;', '',
    ].join('\r\n');
    const { trades, skipped } = importTrades(`\uFEFF${csv}`, 'd');
    expect(skipped).toBe(2);
    expect(trades).toMatchObject([
      { date: '2026-01-02', kind: 'kauf', asset: 'etf', isin: 'IE00B4L5Y983', quantity: 1.1696, price: 85.5, amount: 10_000, fees: 99 },
      { amount: 10_000 },
      { kind: 'verkauf', asset: 'aktie', quantity: 2, price: 200, amount: 40_000, fees: 100, taxes: 1230 },
      { kind: 'dividende', quantity: 0, price: 0, amount: 200, taxes: 53 },
    ]);
    expect(new Set(trades.map((t) => t.id)).size).toBe(4);
    const data = reduce(reduce(emptyData(), { type: 'trade/add', trades }), { type: 'trade/add', trades: importTrades(csv, 'd').trades });
    expect(data.trades).toHaveLength(4);
    const again = importTrades(exportTrades(trades), 'd').trades;
    expect(again.map(({ id: _, ...t }) => t)).toEqual(trades.map(({ id: _, ...t }) => t));
    expect(() => importTrades('Datum;Betrag\n1.1.2026;5', 'd')).toThrow(/Kopfzeile/);
  });

  it('liest Zahlen mit vielen Nachkommastellen', () => {
    expect(['1.234,5678', '12.5', '0,0001', '1.234', '7', 'x', '-1'].map(parseDecimal)).toEqual([1234.5678, 12.5, 0.0001, 1234, 7, undefined, undefined]);
  });

  it('zählt ein Depot mit seinem heutigen Wert und löscht Buchungen mit dem Konto', () => {
    const depot = { id: 'd', name: 'Depot', bankName: '', type: 'depot' as const, currency: 'EUR', group: 'G', inTotal: true, balance: 0, source: { kind: 'manuell' as const } };
    let data = reduce(emptyData(), { type: 'account/save', account: depot });
    data = reduce(data, { type: 'trade/save', trade: trade('2026-01-10', 'kauf', 2, 50) });
    data = reduce(data, { type: 'quote/save', quotes: [{ key: 'fonds a', date: '2026-01-11', price: 60 }] });
    data = reduce(data, { type: 'quote/save', quotes: [{ key: 'fonds a', date: '2026-01-11', price: 70 }] });
    expect(data.quotes).toHaveLength(1);
    expect(balanceOf(depot, [], data)).toBe(14_000);
    expect(reduce(data, { type: 'account/delete', id: 'd' }).trades).toEqual([]);
  });

  it('füllt das Demo-Depot', () => {
    const data = demoData('2026-06-15');
    const list = positions(data.trades, data.quotes, '2026-06-15');
    expect(list.map((p) => p.name)).toEqual(['Weltaktien Index ETF (Beispiel)', 'Euro Anleihen ETF (Beispiel)', 'Maschinenbau Beispiel AG']);
    expect(data.accounts.find((a) => a.id === 'demo-depot')!.balance).toBe(list.reduce((s, p) => s + p.value, 0));
    expect(metrics(data.trades, data.quotes, '2025-06-15', '2026-06-15').twr).toBeGreaterThan(0);
  });
});
