import type { AssetKind, Trade, TradeKind } from './types.ts';
import { parseCsv, parseDay } from './import.ts';
import { formatDate, parseAmount } from './format.ts';
import { ASSETS, TRADE_KINDS, isIncome, securityKey } from './depot.ts';

/** Liest "1.234,5678", "12.5" und "0,0001". Anders als Beträge dürfen Stückzahlen und Kurse viele Nachkommastellen haben. */
export function parseDecimal(text: string): number | undefined {
  const s = text.trim().replace(/[\s\u00a0']/g, '');
  if (!/^\d[\d.,]*$/.test(s)) return undefined;
  const sep = s.includes(',') ? s.lastIndexOf(',') : /^\d{1,3}(\.\d{3})+$/.test(s) ? -1 : s.lastIndexOf('.');
  const value = Number(sep < 0 ? s.replace(/[.,]/g, '') : `${s.slice(0, sep).replace(/[.,]/g, '')}.${s.slice(sep + 1)}`);
  return Number.isFinite(value) ? value : undefined;
}

export const plainDecimal = (value: number): string => String(Number(value.toFixed(6))).replace('.', ',');

const HEADERS = {
  date: /^(datum|date|buchungstag|handelstag)$/i,
  isin: /^isin$/i,
  name: /^(name|wertpapier|bezeichnung|security)$/i,
  asset: /^(typ|anlageklasse|assetklasse|asset ?class|wertpapiertyp)$/i,
  kind: /^(transaktion|transaktionstyp|buchungstyp|art|transaction|action)$/i,
  price: /^(preis|kurs|price)$/i,
  quantity: /^(anzahl|stück|stueck|stücke|quantity|shares)$/i,
  fees: /^(gebühren|gebuehren|gebühr|fees?|provision)$/i,
  taxes: /^(steuern|steuer|tax(es)?)$/i,
  currency: /^(währung|waehrung|currency)$/i,
  rate: /^(wechselkurs|exchange ?rate|fx)$/i,
} as const;

// „Verkauf“ enthält „Kauf“, deshalb steht es zuerst.
const KINDS: [RegExp, TradeKind][] = [
  [/verkauf|sell|sale/i, 'verkauf'], [/kauf|buy|sparplan|purchase/i, 'kauf'], [/dividend|ausschüttung|ertrag/i, 'dividende'],
  [/zins|interest|kupon|coupon/i, 'zinsen'], [/einlieferung|einbuchung|transfer ?in/i, 'einlieferung'], [/auslieferung|ausbuchung|transfer ?out/i, 'auslieferung'],
];
const KINDS_OF_ASSET: [RegExp, AssetKind][] = [
  [/etf/i, 'etf'], [/akti|stock|equity/i, 'aktie'], [/fonds|fund/i, 'fonds'], [/anleihe|bond/i, 'anleihe'], [/krypto|crypto/i, 'krypto'], [/rohstoff|commodit|etc/i, 'rohstoff'],
];

/**
 * Liest Depotbuchungen aus einer CSV-Datei mit Kopfzeile. Die Spalten folgen dem verbreiteten Aufbau
 * Datum, ISIN, Name, Typ, Transaktion, Preis, Anzahl, Gebühren, Steuern, Währung, Wechselkurs.
 * Fremdwährung: Preis geteilt durch den Wechselkurs ergibt Euro, Gebühren und Steuern gelten als Euro.
 * Die Kennung entsteht aus dem Inhalt, damit dieselbe Datei beim zweiten Import nichts verdoppelt.
 */
export function importTrades(text: string, accountId: string): { trades: Trade[]; skipped: number } {
  const body = text.replace(/^\uFEFF/, '');
  for (const delimiter of [';', ',', '\t']) {
    const rows = parseCsv(body, delimiter);
    const has = (row: string[], re: RegExp) => row.some((c) => re.test(c.trim()));
    const head = rows.findIndex((r) => has(r, HEADERS.date) && has(r, HEADERS.price) && has(r, HEADERS.quantity));
    if (head < 0) continue;
    const columns = Object.fromEntries(Object.entries(HEADERS).map(([key, re]) => [key, rows[head]!.findIndex((c) => re.test(c.trim()))])) as Record<keyof typeof HEADERS, number>;
    const at = (row: string[], key: keyof typeof HEADERS) => (columns[key] < 0 ? '' : (row[columns[key]] ?? '').trim());
    const seen = new Map<string, number>();
    const trades: Trade[] = [];
    let skipped = 0;
    for (const row of rows.slice(head + 1)) {
      if (!row.some((c) => c.trim())) continue;
      const date = parseDay(at(row, 'date'));
      const kindText = at(row, 'kind') || at(row, 'asset');
      const kind = KINDS.find(([re]) => re.test(kindText))?.[1];
      const name = at(row, 'name') || at(row, 'isin');
      const quantity = parseDecimal(at(row, 'quantity'));
      const foreign = at(row, 'currency') && at(row, 'currency').toUpperCase() !== 'EUR';
      const rate = foreign ? parseDecimal(at(row, 'rate')) : 1;
      const price = parseDecimal(at(row, 'price').replace(/^-/, ''));
      if (!date || !kind || !name || !quantity || price === undefined || !rate) {
        skipped++;
        continue;
      }
      const isin = /^[A-Z]{2}[A-Z0-9]{9}\d$/i.test(at(row, 'isin')) ? at(row, 'isin').toUpperCase() : undefined;
      const euro = Number((price / rate).toFixed(8));
      const income = isIncome(kind);
      const trade = {
        accountId, date, kind, name, isin,
        asset: KINDS_OF_ASSET.find(([re]) => re.test(at(row, 'asset')))?.[1] ?? 'sonstige',
        quantity: income ? 0 : quantity,
        price: income ? 0 : euro,
        amount: Math.round(euro * quantity * 100),
        fees: Math.abs(parseAmount(at(row, 'fees')) ?? 0),
        taxes: Math.abs(parseAmount(at(row, 'taxes')) ?? 0),
      };
      const content = [accountId, date, kind, securityKey(trade), trade.quantity, trade.amount, trade.fees, trade.taxes].join('|');
      const count = seen.get(content) ?? 0;
      seen.set(content, count + 1);
      trades.push({ ...trade, id: `csv|${content}|${count}` });
    }
    if (!trades.length) throw new Error('In der Datei stehen keine lesbaren Depotbuchungen.');
    return { trades, skipped };
  }
  throw new Error('Das Format wurde nicht erkannt. Die Datei braucht eine Kopfzeile mit mindestens „Datum“, „Preis“ und „Anzahl“.');
}

/** Schreibt Buchungen so, dass `importTrades` und andere Depot-Tracker sie wieder lesen. */
export function exportTrades(trades: Trade[]): string {
  const cell = (s: string) => (/[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const money = (cents: number) => plainDecimal(cents / 100);
  const rows = trades.toSorted((a, b) => a.date.localeCompare(b.date)).map((t) => [
    formatDate(t.date), t.isin ?? '', t.name, ASSETS[t.asset], TRADE_KINDS[t.kind],
    isIncome(t.kind) ? money(t.amount) : plainDecimal(t.price), isIncome(t.kind) ? '1' : plainDecimal(t.quantity), money(t.fees), money(t.taxes), 'EUR', '1',
  ]);
  return [['Datum', 'ISIN', 'Name', 'Typ', 'Transaktion', 'Preis', 'Anzahl', 'Gebühren', 'Steuern', 'Währung', 'Wechselkurs'], ...rows].map((r) => r.map(cell).join(';')).join('\r\n');
}
