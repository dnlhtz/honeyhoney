import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Trade } from '../src/core/types.ts';
import { fetchQuotes, type Wanted } from '../src/quotes/yahoo.ts';
import { positions, quoteWishes } from '../src/core/depot.ts';
import { emptyData, reduce } from '../src/core/store.ts';
import { startFakeQuotes, type FakeQuotes } from './fake-quotes.mjs';

let yahoo: FakeQuotes;
beforeEach(async () => { yahoo = await startFakeQuotes(); });
afterEach(() => yahoo.close());

const ISIN = 'IE00B4L5Y983';
const etf = { key: ISIN, name: 'Welt ETF', isin: ISIN, from: '2026-03-02' };
const run = (wanted: Wanted[] = [etf]) => fetchQuotes(wanted, '2026-03-10', { host: yahoo.url });
const charts = () => yahoo.state.requests.filter((r) => r.path.startsWith('/v8/')).map((r) => r.path.split('/').pop());

describe('Kursabruf', () => {
  it('sucht das Kürzel über die ISIN, bevorzugt Xetra und liefert Tageskurse', async () => {
    yahoo.state.search[ISIN] = [{ symbol: 'IWDA.L', quoteType: 'ETF' }, { symbol: 'NEWS', quoteType: 'NEWS' }, { symbol: 'EUNL.F', quoteType: 'ETF' }, { symbol: 'EUNL.DE', quoteType: 'ETF' }];
    yahoo.state.charts['EUNL.DE'] = { points: [['2026-03-06', 100], ['2026-03-09', null], ['2026-03-10', 102.5], ['2026-03-11', 999]], now: ['2026-03-10', 103] };
    expect(await run()).toEqual({
      quotes: [{ key: ISIN, date: '2026-03-06', price: 100 }, { key: ISIN, date: '2026-03-10', price: 103 }],
      symbols: [{ key: ISIN, symbol: 'EUNL.DE', through: '2026-03-10', manual: undefined }],
      problems: [],
    });
    const chart = yahoo.state.requests.at(-1)!;
    expect(chart.agent).toBe('Mozilla/5.0');
    expect(new Date(Number(chart.query.period1) * 1000).toISOString().slice(0, 10)).toBe('2026-02-25');
  });

  it('rechnet fremde Währungen und Pence in Euro um', async () => {
    yahoo.state.charts['OBST'] = { currency: 'USD', gmtoffset: -18_000, points: [['2026-03-05', 220], ['2026-03-06', 231]] };
    yahoo.state.charts['EURUSD=X'] = { gmtoffset: 0, points: [['2026-03-05', 1.1]] };
    yahoo.state.charts['PENNY.L'] = { currency: 'GBp', gmtoffset: 0, points: [['2026-03-06', 850]] };
    yahoo.state.charts['EURGBP=X'] = { gmtoffset: 0, points: [['2026-03-06', 0.85]] };
    const result = await run([{ key: 'obst', name: 'Obst Inc', symbol: 'OBST', from: '2026-03-02' }, { key: 'penny', name: 'Penny plc', symbol: 'PENNY.L', from: '2026-03-02' }]);
    // Ohne Wechselkurs am selben Tag gilt der letzte davor.
    expect(result.quotes).toEqual([{ key: 'obst', date: '2026-03-05', price: 200 }, { key: 'obst', date: '2026-03-06', price: 210 }, { key: 'penny', date: '2026-03-06', price: 10 }]);
    expect(result.symbols[0]).toMatchObject({ symbol: 'OBST', manual: true });
    expect(charts().filter((s) => s === 'EURUSD=X')).toHaveLength(1);
  });

  it('meldet, was fehlt, und macht mit dem Rest weiter', async () => {
    yahoo.state.search[ISIN] = [{ symbol: 'EUNL.DE', quoteType: 'ETF' }];
    yahoo.state.charts['EUNL.DE'] = { points: [['2026-03-06', 100]] };
    yahoo.state.charts['LEER'] = { points: [] };
    yahoo.state.charts['YEN'] = { currency: 'JPY', points: [['2026-03-06', 100]] };
    const result = await run([
      { key: 'a', name: 'Unbekannt', isin: 'XX0000000001', from: '2026-03-02' }, { key: 'b', name: 'Falsch', symbol: 'GIBTSNICHT', from: '2026-03-02' },
      { key: 'c', name: 'Leer', symbol: 'LEER', from: '2026-03-02' }, { key: 'd', name: 'Yen', symbol: 'YEN', from: '2026-03-02' }, etf,
    ]);
    expect(result.problems).toEqual([
      'Unbekannt: Yahoo Finance kennt die ISIN XX0000000001 nicht. Trage das Kürzel von Hand ein.', 'Falsch: Für das Kürzel GIBTSNICHT liefert Yahoo Finance keine Kurse.',
      'Leer: Für das Kürzel LEER liefert Yahoo Finance keine Kurse.', 'Yen: Der Wechselkurs für JPY fehlt.',
    ]);
    expect(result.quotes).toHaveLength(1);
  });

  it('hört auf, sobald Yahoo Anfragen ablehnt', async () => {
    yahoo.state.status = 429;
    const result = await run([etf, { ...etf, key: 'zwei' }]);
    expect(result).toEqual({ quotes: [], symbols: [], problems: ['Yahoo Finance nimmt gerade keine weiteren Anfragen an. Versuche es später wieder.'] });
    expect(yahoo.state.requests).toHaveLength(1);
  });

  it('fragt nur gehaltene Wertpapiere an und danach nur die letzten Tage', () => {
    const trade = (date: string, kind: Trade['kind'], name: string, isin?: string): Trade => ({ id: `${date}${name}${kind}`, accountId: 'd', date, kind, name, isin, asset: 'etf', quantity: 1, price: 10, amount: 1000, fees: 0, taxes: 0 });
    const trades = [trade('2026-02-01', 'kauf', 'Welt ETF', ISIN), trade('2026-01-05', 'kauf', 'Welt ETF', ISIN), trade('2026-01-05', 'kauf', 'Ohne'), trade('2026-01-05', 'kauf', 'Mit Kürzel'), trade('2026-01-05', 'kauf', 'Weg', 'DE000A0AAAA1'), trade('2026-01-06', 'verkauf', 'Weg', 'DE000A0AAAA1')];
    expect(quoteWishes(trades, [{ key: 'mit kürzel', symbol: 'MK.DE', manual: true }])).toEqual({
      wanted: [{ key: ISIN, name: 'Welt ETF', isin: ISIN, symbol: undefined, from: '2026-01-05' }, { key: 'mit kürzel', name: 'Mit Kürzel', isin: undefined, symbol: 'MK.DE', from: '2026-01-05' }],
      missing: 1,
    });
    // Ein gefundenes Kürzel wird beim nächsten Mal neu gesucht, ein eingetragenes bleibt.
    expect(quoteWishes(trades, [{ key: ISIN, symbol: 'EUNL.DE', through: '2026-03-10' }]).wanted).toEqual([{ key: ISIN, name: 'Welt ETF', isin: ISIN, symbol: undefined, from: '2026-03-03' }]);
    expect(quoteWishes(trades, [{ key: ISIN, symbol: 'IWDA.AS', through: '2026-03-10', manual: true }]).wanted[0]).toMatchObject({ symbol: 'IWDA.AS' });

    let data = reduce({ ...emptyData(), trades }, { type: 'quote/fetched', at: 'jetzt', quotes: [{ key: ISIN, date: '2026-03-10', price: 12 }, { key: ISIN, date: '2026-03-10', price: 13 }], symbols: [{ key: ISIN, symbol: 'EUNL.DE', through: '2026-03-10' }] });
    expect([data.quotes, data.quotesAt]).toEqual([[{ key: ISIN, date: '2026-03-10', price: 13 }], 'jetzt']);
    expect(positions(data.trades, data.quotes, '2026-03-10').find((p) => p.key === ISIN)).toMatchObject({ quantity: 2, value: 2600 });
    data = reduce(data, { type: 'symbol/save', key: ISIN, symbol: ' IWDA.AS ' });
    expect(data.symbols).toEqual([{ key: ISIN, symbol: 'IWDA.AS', manual: true }]);
    expect(reduce(data, { type: 'symbol/save', key: ISIN, symbol: '' }).symbols).toEqual([]);
  });
});
