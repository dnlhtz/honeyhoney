import type { AssetKind, Quote, Trade, TradeKind } from './types.ts';
import { addDays, addMonths, daysBetween } from './dates.ts';

export const ASSETS: Record<AssetKind, string> = {
  etf: 'ETF', aktie: 'Aktien', fonds: 'Fonds', anleihe: 'Anleihen', krypto: 'Krypto', rohstoff: 'Rohstoffe', sonstige: 'Sonstiges',
};
export const TRADE_KINDS: Record<TradeKind, string> = {
  kauf: 'Kauf', verkauf: 'Verkauf', dividende: 'Dividende', zinsen: 'Zinsen', einlieferung: 'Einlieferung', auslieferung: 'Auslieferung',
};

export const isIncome = (kind: TradeKind): boolean => kind === 'dividende' || kind === 'zinsen';
const adds = (kind: TradeKind): boolean => kind === 'kauf' || kind === 'einlieferung';

/** Dasselbe Wertpapier in zwei Depots zählt als eine Position. Ohne ISIN entscheidet der Name. */
export const securityKey = (s: { isin?: string; name: string }): string => s.isin?.toUpperCase() || s.name.trim().toLowerCase();

const EPS = 1e-6;
// Am selben Tag erst Zugänge, dann Erträge, dann Abgänge: So wird nichts verkauft, was erst später am Tag gekauft wurde.
const RANK: Record<TradeKind, number> = { kauf: 0, einlieferung: 0, dividende: 1, zinsen: 1, verkauf: 2, auslieferung: 2 };
const inOrder = (trades: Trade[]): Trade[] => trades.toSorted((a, b) => a.date.localeCompare(b.date) || RANK[a.kind] - RANK[b.kind]);

export interface Lot {
  key: string;
  name: string;
  isin?: string;
  asset: AssetKind;
  /** Negativ heißt: mehr verkauft als gekauft, es fehlen Buchungen. */
  quantity: number;
  /** Einstand des Bestands samt Kaufgebühren, nach Durchschnittskosten. */
  cost: number;
}

export interface Effect {
  trade: Trade;
  /** Gewinn eines Verkaufs nach Gebühren, vor Steuern. */
  realized: number;
  /** Stück vor dieser Buchung. */
  held: number;
}

/** Spielt alle Buchungen der Reihe nach durch. */
export function replay(trades: Trade[]): { lots: Map<string, Lot>; effects: Effect[] } {
  const lots = new Map<string, Lot>();
  const effects: Effect[] = [];
  for (const t of inOrder(trades)) {
    const key = securityKey(t);
    const lot = lots.get(key) ?? { key, name: t.name, isin: t.isin, asset: t.asset, quantity: 0, cost: 0 };
    lots.set(key, lot);
    Object.assign(lot, { name: t.name, isin: t.isin ?? lot.isin, asset: t.asset });
    const held = lot.quantity;
    let realized = 0;
    if (adds(t.kind)) {
      lot.quantity += t.quantity;
      lot.cost += t.amount + t.fees;
    } else if (!isIncome(t.kind)) {
      const basis = held <= 0 ? 0 : t.quantity >= held - EPS ? lot.cost : Math.round((lot.cost * t.quantity) / held);
      if (t.kind === 'verkauf') realized = t.amount - t.fees - basis;
      lot.cost -= basis;
      lot.quantity = Math.abs(held - t.quantity) < EPS ? 0 : held - t.quantity;
    }
    effects.push({ trade: t, realized, held });
  }
  return { lots, effects };
}

type Price = { date: string; price: number };

/** Bekannte Kurse je Wertpapier: aus Käufen und Verkäufen, abgerufen oder eingetragen. Am selben Tag schlägt ein Kurs die Buchung. */
function priceBook(trades: Trade[], quotes: Quote[]): Map<string, Price[]> {
  const book = new Map<string, Price[]>();
  const add = (key: string, date: string, price: number) => {
    if (!(price > 0)) return;
    const list = book.get(key);
    if (list) list.push({ date, price });
    else book.set(key, [{ date, price }]);
  };
  for (const t of trades) if (!isIncome(t.kind)) add(securityKey(t), t.date, t.price);
  for (const q of quotes) add(q.key, q.date, q.price);
  for (const list of book.values()) list.sort((a, b) => a.date.localeCompare(b.date));
  return book;
}

export interface Position extends Lot {
  price?: number;
  priceDate?: string;
  value: number;
  gain: number;
}

/** Bestand am Ende von `day`, bewertet mit dem letzten bekannten Kurs. */
export function positions(trades: Trade[], quotes: Quote[], day: string): Position[] {
  const book = priceBook(trades, quotes);
  return [...replay(trades.filter((t) => t.date <= day)).lots.values()]
    .filter((lot) => lot.quantity !== 0)
    .map((lot) => {
      const last = book.get(lot.key)?.findLast((p) => p.date <= day);
      const value = Math.round(lot.quantity * (last?.price ?? 0) * 100);
      return { ...lot, price: last?.price, priceDate: last?.date, value, gain: value - lot.cost };
    })
    .sort((a, b) => b.value - a.value);
}

export const depotValue = (trades: Trade[], quotes: Quote[], day: string): number => positions(trades, quotes, day).reduce((s, p) => s + p.value, 0);

export interface Day {
  date: string;
  /** Wert am Tagesende. */
  value: number;
  /** Geld, das an diesem Tag ins Depot floss, und Geld, das herauskam (Verkäufe und Erträge nach Steuern und Gebühren). */
  inflow: number;
  outflow: number;
}

/** Wert und Geldflüsse für jeden Tag von `from` bis `to`. Flüsse vor `from` stecken im Wert, zählen aber nicht mit. */
export function daily(trades: Trade[], quotes: Quote[], from: string, to: string): Day[] {
  const list = inOrder(trades);
  const book = priceBook(trades, quotes);
  const quantity = new Map<string, number>();
  const price = new Map<string, number>();
  const next = new Map<string, number>();
  const out: Day[] = [];
  let i = 0;
  for (let date = from; date <= to; date = addDays(date, 1)) {
    let inflow = 0;
    let outflow = 0;
    for (; i < list.length && list[i]!.date <= date; i++) {
      const t = list[i]!;
      const key = securityKey(t);
      if (!isIncome(t.kind)) quantity.set(key, (quantity.get(key) ?? 0) + (adds(t.kind) ? t.quantity : -t.quantity));
      if (t.date < from) continue;
      if (adds(t.kind)) inflow += t.amount + t.fees + t.taxes;
      else outflow += t.amount - t.fees - t.taxes;
    }
    let value = 0;
    for (const [key, held] of quantity) {
      const known = book.get(key) ?? [];
      let n = next.get(key) ?? 0;
      for (; n < known.length && known[n]!.date <= date; n++) price.set(key, known[n]!.price);
      next.set(key, n);
      if (Math.abs(held) > EPS) value += held * (price.get(key) ?? 0) * 100;
    }
    out.push({ date, value: Math.round(value), inflow, outflow });
  }
  return out;
}

/** Interner Zinsfuß pro Jahr für datierte Zahlungen (negativ: eingezahlt). Ohne Vorzeichenwechsel gibt es keinen. */
export function xirr(flows: { date: string; amount: number }[]): number | undefined {
  const first = flows[0]?.date;
  if (!first) return undefined;
  const points = flows.filter((f) => f.amount).map((f) => ({ years: daysBetween(first, f.date) / 365, amount: f.amount }));
  const worth = (rate: number) => points.reduce((s, p) => s + p.amount / (1 + rate) ** p.years, 0);
  let lo = -0.9999;
  let hi = 100;
  if (!(worth(lo) > 0 && worth(hi) < 0)) return undefined;
  for (let n = 0; n < 200 && hi - lo > 1e-9; n++) {
    const mid = (lo + hi) / 2;
    if (worth(mid) > 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export interface Metrics {
  start: number;
  end: number;
  /** Wertzuwachs plus Erträge im Zeitraum, nach Gebühren und Steuern. */
  gain: number;
  /** Zeitgewichtete Rendite im Zeitraum: Wie gut liefen die Anlagen, unabhängig davon, wann Geld dazukam. */
  twr: number;
  /** Rendite pro Jahr auf das eingesetzte Geld. Fehlt für Zeiträume unter 30 Tagen. */
  irr?: number;
  realized: number;
  income: number;
  costs: number;
  /** Einstand des Bestands am Ende. */
  invested: number;
  /** Kursgewinn des Bestands am Ende. */
  open: number;
}

export function metrics(trades: Trade[], quotes: Quote[], from: string, to: string): Metrics {
  const days = daily(trades, quotes, addDays(from, -1), to);
  const start = days[0]!.value;
  const end = days.at(-1)!.value;
  let factor = 1;
  let net = 0;
  const flows = [{ date: days[0]!.date, amount: -start }];
  for (let i = 1; i < days.length; i++) {
    const d = days[i]!;
    // Käufe und Verkäufe laufen zum Kurs des Tages, sie verändern die Rendite also nur um ihre Gebühren.
    const before = days[i - 1]!.value;
    if (before > 0) factor *= (d.value - d.inflow + d.outflow) / before;
    else if (d.inflow > 0) factor *= (d.value + d.outflow) / d.inflow;
    net += d.outflow - d.inflow;
    if (d.inflow || d.outflow) flows.push({ date: d.date, amount: d.outflow - d.inflow });
  }
  flows.push({ date: to, amount: end });
  const until = trades.filter((t) => t.date <= to);
  const { lots, effects } = replay(until);
  const inPeriod = effects.filter((e) => e.trade.date >= from);
  const invested = [...lots.values()].reduce((s, l) => s + l.cost, 0);
  return {
    start, end, invested,
    gain: end - start + net,
    twr: factor - 1,
    irr: daysBetween(from, to) < 30 ? undefined : xirr(flows),
    realized: inPeriod.reduce((s, e) => s + e.realized, 0),
    income: inPeriod.reduce((s, e) => s + (isIncome(e.trade.kind) ? e.trade.amount : 0), 0),
    costs: inPeriod.reduce((s, e) => s + e.trade.fees + e.trade.taxes, 0),
    open: end - invested,
  };
}

export function allocation(list: Position[]): { asset: AssetKind; value: number; share: number }[] {
  const total = list.reduce((s, p) => s + Math.max(0, p.value), 0);
  return (Object.keys(ASSETS) as AssetKind[])
    .map((asset) => ({ asset, value: list.reduce((s, p) => s + (p.asset === asset ? Math.max(0, p.value) : 0), 0) }))
    .filter((a) => a.value > 0)
    .map((a) => ({ ...a, share: a.value / total }))
    .sort((a, b) => b.value - a.value);
}

/**
 * Erträge je Monat: zwölf Monate zurück und zwölf voraus. Erwartet wird, was im Vorjahr je Stück kam,
 * mal dem heutigen Bestand. Das ist eine Fortschreibung, keine Zusage.
 */
export function incomeMonths(trades: Trade[], day: string): { month: string; received: number; expected: number }[] {
  const month = day.slice(0, 7);
  const rows = new Map(Array.from({ length: 24 }, (_, i) => addMonths(month, i - 11)).map((m) => [m, { month: m, received: 0, expected: 0 }]));
  const { lots, effects } = replay(trades.filter((t) => t.date <= day));
  const yearAgo = `${addMonths(month, -12)}${day.slice(7)}`;
  for (const { trade, held } of effects) {
    if (!isIncome(trade.kind)) continue;
    const row = rows.get(trade.date.slice(0, 7));
    if (row) row.received += trade.amount;
    const now = lots.get(securityKey(trade))?.quantity ?? 0;
    const again = rows.get(addMonths(trade.date.slice(0, 7), 12));
    if (again && trade.date > yearAgo && held > EPS && now > EPS) again.expected += Math.round((trade.amount / held) * now);
  }
  return [...rows.values()];
}

/** Welche Wertpapiere einen Kursabruf brauchen: alle noch gehaltenen ab ihrem ersten Tag, danach nur die letzten Tage neu. */
export function quoteWishes(trades: Trade[], symbols: { key: string; symbol: string; through?: string; manual?: boolean }[]) {
  const known = new Map(symbols.map((s) => [s.key, s]));
  const first = new Map<string, string>();
  for (const t of trades) {
    const key = securityKey(t);
    if (!first.has(key) || t.date < first.get(key)!) first.set(key, t.date);
  }
  const held = [...replay(trades).lots.values()].filter((lot) => lot.quantity > EPS);
  const wanted = held.filter((lot) => lot.isin || known.has(lot.key)).map((lot) => {
    const entry = known.get(lot.key);
    return { key: lot.key, name: lot.name, isin: lot.isin, symbol: entry?.manual || !lot.isin ? entry?.symbol : undefined, from: entry?.through ? addDays(entry.through, -7) : first.get(lot.key)! };
  });
  return { wanted, missing: held.length - wanted.length };
}
