import { describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import type { Account, Payment, Tx } from '../src/core/types.ts';
import { formatIban, isValidIban, makeGermanIban, parseAmount, plainAmount } from '../src/core/format.ts';
import { addDays, addMonths, monthEnd, periodAt } from '../src/core/dates.ts';
import { categorize, defaultCategories, matches } from '../src/core/categories.ts';
import { search } from '../src/core/search.ts';
import { balanceHistory, balanceOf, budgetState, categorySums, monthlyFlow } from '../src/core/reports.ts';
import { loanProblems, loanRate, loanState } from '../src/core/loans.ts';
import { baseRateOn, baseRates, missingBaseRate } from '../src/core/baserate.ts';
import { findSubscriptions } from '../src/core/subscriptions.ts';
import { fillPlaceholders, findRecurring, paymentProblems, readPaymentText } from '../src/core/payments.ts';
import { emptyData, reduce } from '../src/core/store.ts';
import { decodeText, importText, withoutKnown } from '../src/core/import.ts';
import { exportTransactions } from '../src/core/export.ts';
import { demoData } from '../src/core/demo.ts';

const IBAN = 'DE89370400440532013000';
const account: Account = { id: 'a', name: 'Giro', bankName: 'Bank', type: 'giro', currency: 'EUR', iban: IBAN, group: 'G', inTotal: true, balance: 10_000, source: { kind: 'bank', provider: 'enablebanking', connectionId: 'v' } };
const cash: Account = { ...account, id: 'c', name: 'Bar', iban: undefined, source: { kind: 'manuell' } };
let n = 0;
const tx = (over: Partial<Tx>): Tx => ({ id: `t${n++}`, accountId: 'a', date: '2026-03-10', valueDate: '2026-03-10', amount: -1000, currency: 'EUR', name: 'Laden', purpose: 'Einkauf', done: false, ...over });

describe('Beträge, IBAN und Tage', () => {
  it.each([
    ['1.234,56', 123_456], ['1,234.56', 123_456], ['-12', -1200], ['12,5 €', 1250], ['1.234', 123_400], ['12.34', 1234], ['0,07', 7], ['50,00-', -5000], ['−3,10', -310], ['+7', 700], ['1.234.567,89', 123_456_789],
  ])('liest %s', (text, cents) => expect(parseAmount(text)).toBe(cents));
  it.each(['', 'abc', '1,234', '12a', '--1', ','])('lehnt „%s“ ab', (text) => expect(parseAmount(text)).toBeUndefined());
  it('schreibt kleine negative Beträge mit Vorzeichen', () => expect(plainAmount(-7)).toBe('-0,07'));
  it('prüft IBANs', () => {
    expect(isValidIban('DE89 3704 0044 0532 0130 00')).toBe(true);
    expect(isValidIban('DE88370400440532013000')).toBe(false);
    expect(isValidIban('GB82WEST12345698765432')).toBe(true);
    expect(isValidIban(makeGermanIban('99990000', '1001'))).toBe(true);
    expect(formatIban(IBAN)).toBe('DE89 3704 0044 0532 0130 00');
  });
  it('rechnet über Monats-, Jahres- und Zeitumstellungsgrenzen', () => {
    expect(addMonths('2026-01', -1)).toBe('2025-12');
    expect(monthEnd('2028-02')).toBe('2028-02-29');
    expect(addDays('2026-03-28', 2)).toBe('2026-03-30');
    expect(periodAt('quartal', '2026-02-10', -1)).toEqual({ from: '2025-10-01', to: '2025-12-31', label: '4. Quartal 2025' });
  });
});

describe('Kategorien und Regeln', () => {
  const data = { ...emptyData(), accounts: [account] };
  it('kennt Platzhalter, reguläre Ausdrücke und Beträge', () => {
    const t = tx({ name: 'Markt (Mitte)', amount: -5500 });
    expect(matches(t, { field: 'name', op: 'muster', value: 'markt (*)' })).toBe(true);
    expect(matches(t, { field: 'name', op: 'regex', value: '^markt' })).toBe(true);
    expect(matches(t, { field: 'name', op: 'regex', value: '(' })).toBe(false);
    expect(matches(t, { field: 'betrag', op: 'kleiner', value: '-50' })).toBe(true);
    expect(matches(t, { field: 'name', op: 'enthaelt', value: '' })).toBe(false);
  });
  it('nimmt die erste passende Regel und lässt Handarbeit in Ruhe', () => {
    const rules = [
      { id: '1', categoryId: 'miete', mode: 'alle' as const, conditions: [{ field: 'name' as const, op: 'enthaelt' as const, value: 'laden' }, { field: 'zweck' as const, op: 'ist' as const, value: 'miete' }] },
      { id: '2', categoryId: 'supermarkt', mode: 'eine' as const, conditions: [{ field: 'name' as const, op: 'enthaelt' as const, value: 'laden' }] },
    ];
    const [auto, hand] = categorize([tx({}), tx({ categoryId: 'auto', categoryBy: 'hand' })], { ...data, rules });
    expect(auto!.categoryId).toBe('supermarkt');
    expect(hand!.categoryId).toBe('auto');
  });
  it('erkennt Umbuchungen zwischen eigenen Konten', () => expect(categorize([tx({ iban: IBAN })], data)[0]!.categoryId).toBe('umbuchung'));
  it('löscht Unterkategorien, Regeln und Budgets mit', () => {
    let d = reduce(data, { type: 'tx/add', transactions: [tx({ id: 'x' })] });
    d = reduce(d, { type: 'tx/category', ids: ['x'], categoryId: 'miete' });
    d = reduce(d, { type: 'budget/save', budget: { id: 'b', categoryId: 'miete', amount: 1, period: 'monat' } });
    d = reduce(d, { type: 'category/delete', id: 'wohnen' });
    expect(d.categories.some((c) => c.id === 'miete')).toBe(false);
    expect(d.budgets).toEqual([]);
    expect(d.transactions[0]!.categoryId).toBeUndefined();
  });
  it('verhindert Kreise im Kategoriebaum', () => {
    const wohnen = data.categories.find((c) => c.id === 'wohnen')!;
    expect(reduce(data, { type: 'category/save', category: { ...wohnen, parentId: 'miete' } })).toBe(data);
  });
});

describe('Suche', () => {
  const ctx = { accounts: [account], categories: defaultCategories() };
  const rent = tx({ name: 'Hausverwaltung Süd', purpose: 'Miete März', amount: -98_000, categoryId: 'miete' });
  it.each([
    ['miete süd', true], ['"miete märz"', true], ['"märz miete"', false], ['980,00', true], ['>500', true], ['<500', false],
    ['kategorie:wohnen', true], ['kategorie:"essen und"', false], ['-miete', false], ['-strom', true], ['konto:giro >900', true], ['kategorie:keine', false],
  ])('%s', (query, hit) => expect(search(query, ctx)(rent)).toBe(hit));
});

describe('Auswertung', () => {
  const categories = defaultCategories();
  const march = periodAt('monat', '2026-03-15');
  it('zählt Teile einzeln, verrechnet Erstattungen und lässt Umbuchungen weg', () => {
    const list = [
      tx({ amount: -10_000, splits: [{ id: '1', amount: -7000, categoryId: 'supermarkt' }, { id: '2', amount: -3000, categoryId: 'miete' }] }),
      tx({ amount: 2000, categoryId: 'supermarkt' }), tx({ amount: -50_000, categoryId: 'umbuchung' }), tx({ amount: -100 }), tx({ amount: 400 }),
    ];
    const out = categorySums(list, categories, march, 'ausgaben').map((r) => [r.category?.id, r.amount]);
    expect(out).toEqual([['leben', 5000], ['wohnen', 3000], [undefined, 100]]);
    expect(monthlyFlow(list, categories, march)).toEqual([{ month: '2026-03', income: 2400, spending: 10_100 }]);
  });
  it('rechnet den Saldo rückwärts und beachtet künftige Buchungen', () => {
    const list = [tx({ date: '2026-03-09', amount: 500 }), tx({ date: '2026-03-10', amount: -1000 }), tx({ date: '2026-03-12', amount: -200 })];
    expect(balanceHistory([account], list, '2026-03-08', '2026-03-10').map((p) => p.balance)).toEqual([10_700, 11_200, 10_200]);
  });
  it('führt manuelle Konten über ihre Umsätze', () => expect(balanceOf(cash, [tx({ accountId: 'c', amount: -300 }), tx({ amount: -1 })])).toBe(9700));
  it('misst Budgets samt Unterkategorien', () => {
    const data = { categories, transactions: [tx({ amount: -4000, categoryId: 'supermarkt' }), tx({ amount: -9000, categoryId: 'supermarkt', date: '2026-02-28' })] };
    expect(budgetState({ id: 'b', categoryId: 'leben', amount: 5000, period: 'monat' }, data, '2026-03-15')).toMatchObject({ spent: 4000, left: 1000 });
  });
});

describe('Zahlungen', () => {
  const good: Payment = { id: 'p', createdAt: '', status: 'entwurf', kind: 'ueberweisung', accountId: 'a', instant: false, orders: [{ name: 'A', iban: IBAN, amount: 1, purpose: '' }] };
  const data = { accounts: [account, cash] };
  it('findet Fehler vor dem Senden', () => {
    expect(paymentProblems(good, data, '2026-03-10')).toEqual([]);
    expect(paymentProblems({ ...good, accountId: 'c' }, data)).toHaveLength(1);
    expect(paymentProblems({ ...good, date: '2026-03-09' }, data, '2026-03-10')).toHaveLength(1);
    expect(paymentProblems({ ...good, orders: [{ name: '', iban: 'DE00', amount: 0, purpose: 'x'.repeat(141) }] }, data)).toHaveLength(4);
    const demo = { accounts: [{ ...account, source: { kind: 'demo' as const } }] };
    expect(paymentProblems({ ...good, kind: 'lastschrift' }, demo)).toHaveLength(3);
    expect(paymentProblems({ ...good, kind: 'lastschrift' }, data)).toHaveLength(4);
    expect(paymentProblems({ ...good, orders: [good.orders[0]!, good.orders[0]!] }, data)).toHaveLength(1);
  });
  it('füllt Platzhalter, auch über den Jahreswechsel', () => {
    expect(fillPlaceholders('Miete {monat}, Rückblick {monat-1}, {quartal-1}, {datum}', '2026-01-05')).toBe('Miete Januar 2026, Rückblick Dezember 2025, Q4 2025, 05.01.2026');
  });
  it('liest eine Rechnung', () => {
    const text = 'Zahlungsempfänger: Malerei Bunt\nIBAN: DE89 3704 0044 0532 0130 00 BIC COBADEFFXXX\nNetto 100,00 €\nRechnungsbetrag: 119,00 €\nVerwendungszweck: RE-2026-17';
    expect(readPaymentText(text)).toEqual({ name: 'Malerei Bunt', iban: IBAN, amount: 11_900, purpose: 'RE-2026-17' });
  });
  it('liest einen Girocode', () => {
    expect(readPaymentText(`BCD\n002\n1\nSCT\n\nVerein\n${IBAN}\nEUR12.5\n\n\nBeitrag`)).toEqual({ name: 'Verein', iban: IBAN, amount: 1250, purpose: 'Beitrag' });
  });
  it('findet regelmäßige Abbuchungen und vergisst beendete', () => {
    const abo = ['2026-01-05', '2026-02-05', '2026-03-05'].map((date) => tx({ date, name: 'Abo', amount: -999 }));
    expect(findRecurring(abo, '2026-03-20')).toMatchObject([{ name: 'Abo', everyMonths: 1, next: '2026-04-05' }]);
    expect(findRecurring(abo, '2026-06-20')).toEqual([]);
  });
});

describe('Bankabruf', () => {
  it('behält eigene Angaben und verdoppelt nichts', () => {
    let d = reduce(emptyData(), { type: 'bank', snapshot: { at: 'x', accounts: [account], transactions: [tx({ id: 'b1' })], holdings: [] } });
    d = reduce(d, { type: 'account/save', account: { ...d.accounts[0]!, name: 'Mein Konto' } });
    d = reduce(d, { type: 'tx/edit', ids: ['b1'], changes: { note: 'Notiz', done: true, amount: 999_999 } });
    d = reduce(d, { type: 'bank', snapshot: { at: 'y', accounts: [{ ...account, balance: 5 }], transactions: [tx({ id: 'b1', purpose: 'neu' })], holdings: [] } });
    expect(d.accounts).toMatchObject([{ name: 'Mein Konto', balance: 5 }]);
    expect(d.transactions).toMatchObject([{ note: 'Notiz', done: true, amount: -1000, purpose: 'neu' }]);
  });
  it('lässt Bankumsätze nicht löschen und Aufteilungen nur aufgehend zu', () => {
    const d = reduce({ ...emptyData(), accounts: [account] }, { type: 'tx/add', transactions: [tx({ id: 'b2' })] });
    expect(reduce(d, { type: 'tx/delete', ids: ['b2'] }).transactions).toHaveLength(1);
    expect(reduce(d, { type: 'tx/split', id: 'b2', splits: [{ id: '1', amount: -999 }] }).transactions[0]!.splits).toBeUndefined();
  });
});

describe('Import', () => {
  it('liest CSV mit Vorspann, Anführungszeichen und Windows-Zeichensatz', () => {
    const text = 'Konto;123\r\n\r\nBuchungstag;Wertstellung;Auftraggeber / Begünstigter;Verwendungszweck;IBAN;Betrag\r\n05.01.2026;06.01.26;"Bäcker ""Süd""";"Brot; frisch";DE89370400440532013000;-1.012,34\r\n';
    const bytes = Uint8Array.from(text, (c) => c.charCodeAt(0));
    expect(importText(decodeText(bytes))).toEqual({ format: 'CSV', transactions: [{ date: '2026-01-05', valueDate: '2026-01-06', amount: -101_234, currency: 'EUR', name: 'Bäcker "Süd"', purpose: 'Brot; frisch', iban: IBAN }] });
  });
  it('liest Soll und Haben in getrennten Spalten', () => {
    expect(importText('Datum;Name;Soll;Haben\n01.02.2026;A;5,00;\n02.02.2026;B;;7,00').transactions.map((t) => t.amount)).toEqual([-500, 700]);
  });
  it('liest MT940 mit Buchung im neuen Jahr', () => {
    const text = ':20:X\r\n:25:1/2\r\n:28C:1/1\r\n:60F:C251231EUR100,00\r\n:61:2512310102DR5,50NMSCNONREF\r\n:86:105?00LASTSCHRIFT?20EREF+E1?21MREF+M1?22SVWZ+Strom Dez\r\n?23ember?30GENODEF1?31DE89370400440532013000?32Stadt?33werke\r\n:62F:C260102EUR94,50\r\n-\r\n';
    expect(importText(text).transactions).toEqual([{ date: '2026-01-02', valueDate: '2025-12-31', amount: -550, currency: 'EUR', name: 'Stadtwerke', purpose: 'Strom Dezember', iban: IBAN, bic: 'GENODEF1', bookingText: 'LASTSCHRIFT', endToEndId: 'E1', mandateId: 'M1' }]);
  });
  it('löst CAMT-Sammler auf', () => {
    const detail = (a: string, name: string) => `<TxDtls><AmtDtls><TxAmt><Amt Ccy="EUR">${a}</Amt></TxAmt></AmtDtls><RltdPties><Cdtr><Nm>${name}</Nm></Cdtr></RltdPties><RmtInf><Ustrd>Lohn</Ustrd></RmtInf></TxDtls>`;
    const xml = `<?xml version="1.0"?><Document xmlns="x"><BkToCstmrStmt><Stmt><Ntry><Amt Ccy="EUR">30.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><BookgDt><Dt>2026-01-05</Dt></BookgDt><NtryDtls>${detail('10.00', 'A &amp; B')}${detail('20.00', 'C')}</NtryDtls></Ntry></Stmt></BkToCstmrStmt></Document>`;
    expect(importText(xml).transactions.map((t) => [t.name, t.amount])).toEqual([['A & B', -1000], ['C', -2000]]);
  });
  it('liest QIF und OFX', () => {
    expect(importText("!Type:Bank\nD01/31/2026\nT-1,234.50\nPLaden\nMZweck\n^\n").transactions).toMatchObject([{ date: '2026-01-31', amount: -123_450, name: 'Laden' }]);
    expect(importText('OFXHEADER:100\n<OFX><CURDEF>EUR<STMTTRN><DTPOSTED>20260131120000<TRNAMT>-5.00<NAME>A &amp; B<MEMO>Z</STMTTRN></OFX>').transactions).toMatchObject([{ date: '2026-01-31', amount: -500, name: 'A & B' }]);
  });
  it('meldet Unbekanntes', () => expect(() => importText('hallo')).toThrow(/Kopfzeile/));
  it('überspringt Bekanntes, aber nicht den zweiten gleichen Kauf', () => {
    const row = { date: '2026-03-10', valueDate: '2026-03-10', amount: -1000, currency: 'EUR', name: 'Laden', purpose: 'Einkauf' };
    expect(withoutKnown([row, row], [tx({})])).toHaveLength(1);
  });
});

describe('Export', () => {
  const list = [tx({ date: '2026-01-02', amount: -550, name: 'Käse & <Co>', purpose: 'Strom Dezember', iban: IBAN }), tx({ date: '2026-01-03', amount: 1, name: 'B', purpose: '=1+1' })];
  const input = { transactions: list, accounts: [account], categories: defaultCategories(), closing: new Map([['a', 10_000]]) };
  const text = (f: 'csv' | 'camt' | 'mt940' | 'ofx') => decodeText(exportTransactions(f, input));
  it.each(['csv', 'camt', 'mt940', 'ofx'] as const)('%s lässt sich wieder einlesen', (format) => {
    const back = importText(text(format)).transactions;
    expect(back.map((t) => [t.date, t.amount])).toEqual([['2026-01-02', -550], ['2026-01-03', 1]]);
    expect(back[0]).toMatchObject({ name: 'Käse & <Co>', purpose: 'Strom Dezember' });
  });
  it('entschärft Formeln in CSV', () => expect(text('csv')).toContain(";'=1+1;"));
  it('schreibt Anfangs- und Endsaldo', () => expect(text('mt940')).toMatch(/:60F:C260102EUR105,49[\s\S]*:62F:C260103EUR100,00/));
  it('schreibt eine Excel-Datei mit Zahlen und echten Tagen', () => {
    const sheet = strFromU8(unzipSync(exportTransactions('xlsx', input))['xl/worksheets/sheet1.xml']!);
    expect(sheet).toContain('<v>-5.5</v>');
    expect(sheet).toContain('<v>46024</v>');
  });
});

describe('Demodaten', () => {
  it('sind vollständig und liegen nicht in der Zukunft', () => {
    for (const day of ['2026-12-24', '2028-02-29', '2027-01-01']) {
      const d = demoData(day);
      expect(d.transactions.length).toBeGreaterThan(250);
      expect(d.transactions.every((t) => t.date <= day && /^\d{4}-\d\d-\d\d$/.test(t.date) && Number.isInteger(t.amount))).toBe(true);
      expect(d.transactions.filter((t) => !t.categoryId).length).toBeLessThan(20);
    }
  });
});

describe('Abos', () => {
  const monthly = (name: string, amount: number, months: string[], more: Partial<Tx> = {}) => months.map((m) => tx({ date: `${m}-05`, name, amount, ...more }));
  const year = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06'];
  const find = (transactions: Tx[], marks = {}, day = '2026-06-20') => findSubscriptions({ transactions, categories: defaultCategories(), subscriptionMarks: marks }, day);

  it('erkennt Abos am Anbieter, am Zweck oder an der Kategorie und trennt sie von festen Kosten', () => {
    const found = find([
      ...monthly('NETFLIX.COM 4711 Amsterdam', -1399, year),
      ...monthly('Filmkiste', -999, year, { purpose: 'Monatsabo' }),
      ...monthly('Klangwolke', -1099, year, { categoryId: 'abos' }),
      ...monthly('Hausverwaltung Ahornweg', -98000, year, { purpose: 'Miete' }),
      ...monthly('Supermarkt', -2000, ['2026-01', '2026-03', '2026-06']),
      ...monthly('Arbeitgeber', 300000, year),
    ]);
    expect(found.map((s) => [s.name, s.kind, s.rhythm, s.amount, s.perYear, s.next, s.since, s.count])).toEqual([
      ['Hausverwaltung Ahornweg', 'fix', 1, 98000, 1176000, '2026-07-05', '2026-01-05', 6],
      ['NETFLIX.COM 4711 Amsterdam', 'abo', 1, 1399, 16788, '2026-07-05', '2026-01-05', 6],
      ['Klangwolke', 'abo', 1, 1099, 13188, '2026-07-05', '2026-01-05', 6],
      ['Filmkiste', 'abo', 1, 999, 11988, '2026-07-05', '2026-01-05', 6],
    ]);
  });

  it('kennt Jahresabos nach zwei Abbuchungen, Preiserhöhungen und mehrere Verträge beim selben Empfänger', () => {
    const found = find([
      tx({ date: '2025-06-01', name: 'Zeitung Jahresabo', amount: -12000 }), tx({ date: '2026-06-01', name: 'Zeitung Jahresabo', amount: -12000 }),
      ...monthly('Spotify', -999, year.slice(0, 4)), ...monthly('Spotify', -1099, year.slice(4)),
      ...monthly('PayPal Europe', -500, year, { purpose: 'Patreon' }), ...monthly('PayPal Europe', -4900, year.map((m) => m), { purpose: 'Fitnessstudio' }),
      tx({ date: '2026-02-01', name: 'Einmal', amount: -5000 }), tx({ date: '2026-03-01', name: 'Einmal', amount: -5000 }),
    ]);
    expect(found.map((s) => [s.name, s.rhythm, s.amount, s.previousAmount])).toEqual([
      ['PayPal Europe', 1, 4900, undefined], ['Spotify', 1, 1099, 999], ['Zeitung Jahresabo', 12, 12000, undefined], ['PayPal Europe', 1, 500, undefined],
    ]);
    expect(new Set(found.map((s) => s.key)).size).toBe(4);
  });

  it('vergisst beendete Abos und folgt der Entscheidung des Nutzers', () => {
    const list = [...monthly('Netflix', -1399, year), ...monthly('Stadtwerke', -7400, year)];
    expect(find(list, {}, '2026-09-01')).toEqual([]);
    const [power, netflix] = find(list);
    expect([power!.kind, power!.by, netflix!.kind]).toEqual(['fix', 'erkannt', 'abo']);
    let data = reduce({ ...emptyData(), transactions: list }, { type: 'subscription/mark', key: power!.key, mark: 'abo' });
    data = reduce(data, { type: 'subscription/mark', key: netflix!.key, mark: 'kein' });
    expect(findSubscriptions(data, '2026-06-20').map((s) => [s.name, s.kind, s.by])).toEqual([['Stadtwerke', 'abo', 'hand'], ['Netflix', 'fix', 'hand']]);
    data = reduce(data, { type: 'subscription/mark', key: netflix!.key });
    expect(data.subscriptionMarks).toEqual({ [power!.key]: 'abo' });
  });
});

describe('Verliehenes Geld', () => {
  const loan = { id: 'l', person: 'Kim', amount: 100_000, date: '2026-01-01', repayments: [] as { id: string; date: string; amount: number; txId?: string }[] };

  it('rechnet zinslos den Rest aus und merkt, wenn alles zurück ist', () => {
    expect(loanState(loan, '2026-06-01')).toEqual({ repaid: 0, interest: 0, owed: 100_000, over: 0, done: false });
    const part = { ...loan, repayments: [{ id: 'r1', date: '2026-02-01', amount: 40_000 }, { id: 'r2', date: '2026-07-01', amount: 60_000 }] };
    // Was nach dem Stichtag kommt, zählt noch nicht.
    expect(loanState(part, '2026-06-01')).toMatchObject({ repaid: 40_000, owed: 60_000, done: false });
    expect(loanState(part, '2026-07-01')).toMatchObject({ repaid: 100_000, owed: 0, done: true });
    expect(loanState({ ...loan, repayments: [{ id: 'r', date: '2026-02-01', amount: 100_500 }] }, '2026-03-01')).toMatchObject({ owed: 0, over: 500, done: true });
  });

  it('rechnet Zinsen taggenau auf den offenen Betrag, Rückzahlungen tilgen zuerst die Zinsen', () => {
    const paid = { ...loan, interestRate: 3.65 };
    // 1.000 € zu 3,65 % sind 10 Cent am Tag.
    expect(loanState(paid, '2026-01-11')).toMatchObject({ interest: 100, owed: 100_100 });
    expect(loanState(paid, '2027-01-01')).toMatchObject({ interest: 3650, owed: 103_650 });
    // Nach 100 Tagen kommen 500 €: 10 € Zinsen, 490 € Tilgung. Danach laufen 5,1 Cent am Tag.
    const half = { ...paid, repayments: [{ id: 'r', date: '2026-04-11', amount: 50_000 }] };
    expect(loanState(half, '2026-04-11')).toMatchObject({ repaid: 50_000, interest: 1000, owed: 51_000 });
    expect(loanState(half, '2026-07-20')).toMatchObject({ interest: 1510, owed: 51_510 });
    // Ist der Betrag getilgt, laufen keine Zinsen mehr.
    const all = { ...paid, repayments: [{ id: 'r', date: '2026-04-11', amount: 101_000 }] };
    expect(loanState(all, '2030-01-01')).toEqual({ repaid: 101_000, interest: 1000, owed: 0, over: 0, done: true });
  });

  it('rechnet Zinsen über dem Basiszinssatz mit dem Satz jedes Tages', () => {
    expect(baseRateOn('2026-06-30')).toBe(1.27);
    expect(baseRateOn('2026-07-01')).toBe(1.52);
    expect(baseRateOn('2027-03-01')).toBe(2.02);
    expect(baseRateOn('2020-05-05')).toBe(-0.88);
    const base = { id: 'b', person: 'Kim', amount: 365_000, date: '2026-06-21', interestRate: 5, interestBase: true, repayments: [] } satisfies import('../src/core/types.ts').Loan;
    expect(loanRate(base, '2026-06-21')).toBeCloseTo(6.27);
    // Zehn Tage zu 6,27 % und zehn Tage zu 6,52 % auf 3.650 €: 6,27 € plus 6,52 €.
    expect(loanState(base, '2026-07-11')).toMatchObject({ interest: 1279, owed: 366_279 });
    // Ein negativer Basiszinssatz drückt den Zins nie unter null.
    expect(loanRate({ interestRate: 0.5, interestBase: true }, '2020-05-05')).toBe(0);
    expect(loanRate({ interestRate: 0, interestBase: true }, '2026-08-01')).toBe(1.52);
    // Ein selbst nachgetragener Wert gilt ab seinem Tag.
    const own = baseRates([{ from: '2027-07-01', rate: 3 }]);
    expect(baseRateOn('2027-08-01', own)).toBe(3);
    expect(missingBaseRate('2027-06-30')).toBeUndefined();
    expect(missingBaseRate('2027-07-01')).toBe('2027-07-01');
    expect(missingBaseRate('2027-08-01', [{ from: '2027-07-01', rate: 3 }])).toBeUndefined();
    expect(missingBaseRate('2028-02-01', [{ from: '2027-07-01', rate: 3 }])).toBe('2028-01-01');
    let data = reduce(emptyData(), { type: 'baserate/save', from: '2027-07-01', rate: 3 });
    expect(reduce(data, { type: 'baserate/save', from: '2027-08-15', rate: 3 }).baseRates).toHaveLength(1);
    data = reduce(data, { type: 'baserate/save', from: '2027-07-01' });
    expect(data.baseRates).toEqual([]);
  });

  it('prüft die Angaben und lässt einen Umsatz nur einmal als Rückzahlung zu', () => {
    expect(loanProblems({ person: ' ', amount: 0, date: '', interestRate: 120, dueDate: undefined })).toHaveLength(4);
    expect(loanProblems({ ...loan, dueDate: '2025-12-01' })).toEqual(['Die Rückzahlung kann nicht vor dem Verleihen fällig sein.']);
    let data = reduce(emptyData(), { type: 'loan/save', loan: { ...loan, repayments: [{ id: 'r', date: '2026-02-01', amount: 100, txId: 't1' }] } });
    expect(data.loans).toHaveLength(1);
    data = reduce(data, { type: 'loan/save', loan: { ...loan, id: 'zwei', repayments: [{ id: 'r', date: '2026-02-01', amount: 100, txId: 't1' }] } });
    data = reduce(data, { type: 'loan/save', loan: { ...loan, id: 'drei', amount: -5 } });
    expect(data.loans.map((l) => l.id)).toEqual(['l']);
    expect(reduce(data, { type: 'loan/delete', id: 'l' }).loans).toEqual([]);
  });
});
