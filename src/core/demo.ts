import type { Account, Data, Holding, Rule, Tx } from './types.ts';
import { categorize } from './categories.ts';
import { addDays, addMonths, monthEnd } from './dates.ts';
import { makeGermanIban } from './format.ts';
import { emptyData } from './store.ts';

/** Reproduzierbarer Zufall, damit Demo und Tests immer gleich aussehen. */
function random(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return s / 4_294_967_296;
  };
}

/** Erfundene Konten und Umsätze der letzten 14 Monate. Alle Namen und IBANs sind ausgedacht. */
export function demoData(today: string): Data {
  const rnd = random(7);
  const source = { kind: 'demo' } as const;
  const iban = (n: number) => makeGermanIban('99990000', String(n));
  const base = { currency: 'EUR', inTotal: true, holder: 'Alex Beispiel', updatedAt: `${today}T08:00:00.000Z`, source };
  const accounts: Account[] = [
    { ...base, id: 'demo-giro', name: 'Girokonto', bankName: 'Demobank', type: 'giro', iban: iban(1001), group: 'Alltag', balance: 284_317, overdraft: 100_000 },
    { ...base, id: 'demo-karte', name: 'Kreditkarte', bankName: 'Demobank', type: 'kreditkarte', group: 'Alltag', balance: -31_460 },
    { ...base, id: 'demo-tagesgeld', name: 'Tagesgeld', bankName: 'Demobank', type: 'spar', iban: iban(1002), group: 'Rücklagen', balance: 1_265_000 },
    { ...base, id: 'demo-depot', name: 'Depot', bankName: 'Demobank', type: 'depot', group: 'Rücklagen', balance: 0 },
  ];
  const transactions: Tx[] = [];
  const add = (accountId: string, date: string, amount: number, name: string, purpose: string, extra: Partial<Tx> = {}) => {
    if (date > today) return;
    transactions.push({ id: `demo-${transactions.length}`, accountId, date, valueDate: date, amount: Math.round(amount), currency: 'EUR', name, purpose, done: date < addDays(today, -40), ...extra });
  };
  const debit = { bookingText: 'Lastschrift' };
  const day = (month: string, d: number) => {
    const last = monthEnd(month);
    const wanted = `${month}-${String(d).padStart(2, '0')}`;
    return wanted > last ? last : wanted;
  };
  for (let i = 13; i >= 0; i--) {
    const month = addMonths(today.slice(0, 7), -i);
    const n = Number(month.slice(5));
    const g = 'demo-giro';
    add(g, day(month, 28), 328_450, 'Werkstatt Morgenrot GmbH', `Gehalt ${month}`, { iban: iban(5001), bookingText: 'Gutschrift' });
    add(g, day(month, 1), -98_000, 'Hausverwaltung Ahornweg', 'Miete Wohnung 12', { iban: iban(5002), bookingText: 'Dauerauftrag' });
    add(g, day(month, 3), -7_400, 'Stadtwerke Musterstadt', 'Abschlag Strom, Vertrag 48213', { iban: iban(5003), ...debit });
    add(g, day(month, 5), -3_499, 'Funkwelle Telekom', `Rechnung ${month} Internet`, { iban: iban(5004), ...debit });
    add(g, day(month, 2), -30_000, 'Alex Beispiel', 'Sparen', { iban: iban(1002), bookingText: 'Dauerauftrag' });
    add('demo-tagesgeld', day(month, 2), 30_000, 'Alex Beispiel', 'Sparen', { iban: iban(1001), bookingText: 'Gutschrift' });
    add('demo-karte', day(month, 9), -1_299, 'Filmkiste Streaming', 'Monatsabo', debit);
    add('demo-karte', day(month, 14), -1_099, 'Klangwolke Musik', 'Monatsabo', debit);
    add(g, day(month, 15), -4_900, 'Verkehrsbund Mitte', 'Monatskarte', { iban: iban(5005), ...debit });
    if (n % 3 === 1) add(g, day(month, 10), -5_508, 'Rundfunkbeitrag', 'Beitrag Quartal', { iban: iban(5006), ...debit });
    if (n % 3 === 0) add('demo-tagesgeld', monthEnd(month), 5_120 + rnd() * 900, 'Demobank', 'Zinsen Quartal', { bookingText: 'Zinsen' });
    if (n === 1) add(g, day(month, 4), -18_740, 'Hanse Schutz Versicherung', 'Haftpflicht und Hausrat', { iban: iban(5007), ...debit });
    if (n === 6) add(g, day(month, 19), 41_230, 'Finanzamt Musterstadt', 'Einkommensteuer Erstattung', { iban: iban(5008), bookingText: 'Gutschrift' });
    if (n === 8) add('demo-karte', day(month, 6), -64_800, 'Ferienhaus Dünenblick', 'Buchung 7 Nächte');
    for (let k = 0; k < 9; k++) add(g, day(month, 1 + Math.floor(rnd() * 28)), -(1_250 + rnd() * 6_800), rnd() < 0.6 ? 'Supermarkt Lindenhof' : 'Biomarkt Grünkern', 'Kartenzahlung', { bookingText: 'Kartenzahlung' });
    for (let k = 0; k < 4; k++) add('demo-karte', day(month, 1 + Math.floor(rnd() * 28)), -(890 + rnd() * 4_200), ['Café Zeitlos', 'Trattoria Oliva', 'Bistro am Markt'][Math.floor(rnd() * 3)]!, 'Kartenzahlung');
    for (let k = 0; k < 2; k++) add(g, day(month, 1 + Math.floor(rnd() * 28)), -(640 + rnd() * 2_300), 'Drogerie Sonnenschein', 'Kartenzahlung', { bookingText: 'Kartenzahlung' });
    if (rnd() < 0.7) add('demo-karte', day(month, 1 + Math.floor(rnd() * 28)), -(1_500 + rnd() * 9_000), 'Buchhandlung Eselsohr', 'Kartenzahlung');
    if (rnd() < 0.4) add('demo-karte', day(month, 1 + Math.floor(rnd() * 28)), -(2_900 + rnd() * 7_000), 'Kaufhaus Kornfeld', 'Bestellung online');
  }
  const rule = (id: string, categoryId: string, value: string, field: 'name' | 'zweck' = 'name'): Rule =>
    ({ id: `demo-r-${id}`, categoryId, mode: 'eine', conditions: value.split('|').map((v) => ({ field, op: 'enthaelt', value: v })) });
  const holdings: Holding[] = [
    { id: 'demo-h1', accountId: 'demo-depot', name: 'Weltaktien Index ETF (Beispiel)', quantity: 74, quote: 98.42, quoteCurrency: 'EUR', quoteDate: today, entryQuote: 81.1, value: 728_308, profit: 128_168 },
    { id: 'demo-h2', accountId: 'demo-depot', name: 'Euro Anleihen ETF (Beispiel)', quantity: 30, quote: 47.05, quoteCurrency: 'EUR', quoteDate: today, entryQuote: 49.2, value: 141_150, profit: -6_450 },
  ];
  accounts[3]!.balance = holdings.reduce((s, h) => s + h.value, 0);
  const data: Data = {
    ...emptyData(),
    accounts,
    transactions,
    holdings,
    lastSync: `${today}T08:00:00.000Z`,
    rules: [
      rule('gehalt', 'gehalt', 'Gehalt', 'zweck'), rule('miete', 'miete', 'Hausverwaltung'), rule('energie', 'energie', 'Stadtwerke'),
      rule('internet', 'internet', 'Funkwelle|Rundfunkbeitrag'), rule('super', 'supermarkt', 'Supermarkt|Biomarkt'),
      rule('essen', 'restaurant', 'Café|Trattoria|Bistro'), rule('drogerie', 'drogerie', 'Drogerie'), rule('abo', 'abos', 'Filmkiste|Klangwolke'),
      rule('bahn', 'bahn', 'Verkehrsbund'), rule('reise', 'reisen', 'Ferienhaus'), rule('buch', 'hobby', 'Buchhandlung'),
      rule('vers', 'versicherung', 'Versicherung'), rule('steuer', 'steuern', 'Finanzamt'), rule('zins', 'ertraege', 'Zinsen', 'zweck'),
    ],
    budgets: [
      { id: 'demo-b1', categoryId: 'leben', amount: 65_000, period: 'monat' },
      { id: 'demo-b2', categoryId: 'freizeit', amount: 12_000, period: 'monat' },
      { id: 'demo-b3', categoryId: 'reisen', amount: 120_000, period: 'jahr' },
    ],
    templates: [{
      id: 'demo-t1', title: 'Nebenkosten', kind: 'ueberweisung', accountId: 'demo-giro', instant: false,
      orders: [{ name: 'Hausverwaltung Ahornweg', iban: iban(5002), amount: 4_500, purpose: 'Nebenkosten {monat}' }],
    }],
  };
  return { ...data, transactions: categorize(data.transactions, data) };
}
