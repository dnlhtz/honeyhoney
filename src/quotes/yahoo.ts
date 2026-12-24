import type { Quote, SecuritySymbol } from '../core/types.ts';
import { addDays } from '../core/dates.ts';

export interface Wanted {
  key: string;
  name: string;
  isin?: string;
  /** Kürzel bei Yahoo Finance, etwa EUNL.DE. Fehlt es, wird es über die ISIN gesucht. */
  symbol?: string;
  from: string;
}

export interface Fetched {
  quotes: Quote[];
  symbols: SecuritySymbol[];
  problems: string[];
}

interface Options {
  fetch?: typeof fetch;
  /** Nur für Tests: ein Server, der beide Dienste nachstellt. */
  host?: string;
  pauseMs?: number;
}

interface Chart {
  meta: { currency?: string; gmtoffset?: number; regularMarketPrice?: number; regularMarketTime?: number };
  timestamp?: number[];
  indicators?: { quote?: { close?: (number | null)[] }[] };
}

class Stop extends Error {}

/** Handelsplätze, die in Euro notieren, zuerst: Xetra, dann die übrigen deutschen Börsen, dann Amsterdam, Paris, Mailand, Wien. */
const VENUES = ['.DE', '.F', '.SG', '.MU', '.DU', '.HM', '.BE', '.HA', '.AS', '.PA', '.MI', '.VI'];
const KINDS = new Set(['EQUITY', 'ETF', 'MUTUALFUND', 'INDEX', 'CRYPTOCURRENCY', 'CURRENCY', 'FUTURE']);
/** Manche Börsen notieren in Hundertsteln, London etwa in Pence. */
const MINOR: Record<string, string> = { GBp: 'GBP', GBX: 'GBP', ZAc: 'ZAR', ILA: 'ILS' };

/**
 * Holt Tagesschlusskurse von Yahoo Finance und rechnet sie in Euro um. Die Schnittstelle ist nicht offiziell
 * und kann sich ändern. An Yahoo gehen nur ISIN oder Kürzel, nie Stückzahlen oder Beträge.
 */
export async function fetchQuotes(wanted: Wanted[], today: string, options: Options = {}): Promise<Fetched> {
  const http = options.fetch ?? fetch;
  const search = options.host ?? 'https://query2.finance.yahoo.com';
  const charts = options.host ?? 'https://query1.finance.yahoo.com';
  const out: Fetched = { quotes: [], symbols: [], problems: [] };

  const get = async <T>(url: string): Promise<T | undefined> => {
    let res: Response;
    try {
      // Mit einer ausführlichen Browserkennung ohne Cookies antwortet Yahoo mit 429.
      res = await http(url, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
    } catch (e) {
      throw new Stop('Yahoo Finance ist nicht erreichbar. Prüfe die Internetverbindung.', { cause: e });
    }
    if (res.status === 429) throw new Stop('Yahoo Finance nimmt gerade keine weiteren Anfragen an. Versuche es später wieder.');
    if (res.status === 404) return undefined;
    if (!res.ok) throw new Error(`Yahoo Finance meldet einen Fehler (${res.status}).`);
    return (await res.json()) as T;
  };

  const findSymbol = async (isin: string): Promise<string | undefined> => {
    const result = await get<{ quotes?: { symbol?: string; quoteType?: string }[] }>(`${search}/v1/finance/search?${new URLSearchParams({ q: isin, quotesCount: '20', newsCount: '0' })}`);
    const found = (result?.quotes ?? []).filter((q) => q.symbol && KINDS.has(q.quoteType ?? '')).map((q) => q.symbol!);
    return VENUES.map((venue) => found.find((s) => s.endsWith(venue))).find((s) => s) ?? found[0];
  };

  /** Schlusskurse in der Währung des Handelsplatzes, je Kalendertag am Ort der Börse. */
  const history = async (symbol: string, from: string): Promise<{ currency: string; days: { date: string; price: number }[] } | undefined> => {
    const period = (day: string) => String(Math.floor(Date.parse(`${day}T00:00:00Z`) / 1000));
    const query = new URLSearchParams({ period1: period(addDays(from, -5)), period2: period(addDays(today, 2)), interval: '1d' });
    const chart = (await get<{ chart?: { result?: Chart[] | null } }>(`${charts}/v8/finance/chart/${encodeURIComponent(symbol)}?${query}`))?.chart?.result?.[0];
    if (!chart) return undefined;
    const local = (seconds: number) => new Date((seconds + (chart.meta.gmtoffset ?? 0)) * 1000).toISOString().slice(0, 10);
    const byDay = new Map<string, number>();
    const closes = chart.indicators?.quote?.[0]?.close ?? [];
    (chart.timestamp ?? []).forEach((t, i) => {
      const price = closes[i];
      if (typeof price === 'number' && price > 0) byDay.set(local(t), price);
    });
    const { regularMarketPrice: now, regularMarketTime: at } = chart.meta;
    if (now && at) byDay.set(local(at), now);
    const days = [...byDay].map(([date, price]) => ({ date, price })).filter((d) => d.date <= today).sort((a, b) => a.date.localeCompare(b.date));
    return { currency: chart.meta.currency ?? 'EUR', days };
  };

  const rates = new Map<string, Promise<{ date: string; price: number }[]>>();
  const earliest = wanted.reduce((d, w) => (w.from < d ? w.from : d), today);
  /** Wie viele Einheiten der Währung ein Euro kostet, am Tag selbst oder am letzten Tag davor mit Kurs. */
  const perEuro = async (currency: string, date: string): Promise<number | undefined> => {
    if (!rates.has(currency)) rates.set(currency, history(`EUR${currency}=X`, earliest).then((h) => h?.days ?? []));
    const list = await rates.get(currency)!;
    return (list.findLast((r) => r.date <= date) ?? list[0])?.price;
  };

  try {
    for (const [i, w] of wanted.entries()) {
      if (i && options.pauseMs) await new Promise((resolve) => setTimeout(resolve, options.pauseMs));
      try {
        const symbol = w.symbol ?? (w.isin ? await findSymbol(w.isin) : undefined);
        if (!symbol) {
          out.problems.push(`${w.name}: Yahoo Finance kennt ${w.isin ? `die ISIN ${w.isin}` : 'das Wertpapier'} nicht. Trage das Kürzel von Hand ein.`);
          continue;
        }
        const result = await history(symbol, w.from);
        if (!result?.days.length) {
          out.problems.push(`${w.name}: Für das Kürzel ${symbol} liefert Yahoo Finance keine Kurse.`);
          continue;
        }
        const currency = MINOR[result.currency] ?? result.currency;
        const scale = result.currency in MINOR ? 0.01 : 1;
        const quotes: Quote[] = [];
        for (const d of result.days) {
          const rate = currency === 'EUR' ? 1 : await perEuro(currency, d.date);
          if (rate) quotes.push({ key: w.key, date: d.date, price: Number(((d.price * scale) / rate).toFixed(6)) });
        }
        if (!quotes.length) {
          out.problems.push(`${w.name}: Der Wechselkurs für ${currency} fehlt.`);
          continue;
        }
        out.quotes.push(...quotes);
        out.symbols.push({ key: w.key, symbol, through: quotes.at(-1)!.date, manual: w.symbol ? true : undefined });
      } catch (e) {
        if (e instanceof Stop) throw e;
        out.problems.push(`${w.name}: ${(e as Error).message}`);
      }
    }
  } catch (e) {
    // Was bis hierher kam, bleibt erhalten.
    out.problems.push((e as Error).message);
  }
  return out;
}
