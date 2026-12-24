import { beforeEach, describe, expect, it } from 'vitest';
import { Fints, type FintsConnection } from '../src/bank/fints.ts';
import type { BankQuestion, BankSession } from '../src/bank/provider.ts';
import { emptyData, reduce } from '../src/core/store.ts';
import { paymentProblems } from '../src/core/payments.ts';
import { client, state } from './fake-fints.mjs';

let saved: FintsConnection[];
let questions: BankQuestion[];
const make = (connections: FintsConnection[] = []) => new Fints({ productId: 'TESTPRODUKT', connections }, { version: '1.0', client, save: async (c) => { saved = structuredClone(c); } });
const session = (answers: Record<string, string> = {}): BankSession => ({
  signal: new AbortController().signal,
  authorize: () => Promise.reject(new Error('Nicht gebraucht.')),
  ask: async (q) => { questions.push(q); return answers[q.title] ?? answers[q.kind] ?? ''; },
});
const login = { bankName: 'Testbank', blz: '120 300 00', url: 'https://bank.example/fints', userId: ' erika ', pin: '12345', savePin: true };
const calls = (name: string) => state.calls.filter((c) => c.name === name);

beforeEach(() => { saved = []; questions = []; state.calls.length = 0; state.logins = 0; });

describe('FinTS', () => {
  it('verbindet mit Freigabe in der App und holt Konten, Umsätze, Karte und Depot', async () => {
    const bank = make();
    const id = await bank.connect(login, session({ wahl: '921' }));
    expect(questions.map((q) => q.kind)).toEqual(['wahl', 'freigabe', 'freigabe']);
    expect(questions[0]!.options).toEqual([{ value: '921', label: 'App-Freigabe' }, { value: '910', label: 'chipTAN manuell' }]);
    expect(questions[2]!.text).toMatch(/noch keine Freigabe gesehen/);
    expect(calls('synchronize')[0]).toMatchObject({ url: 'https://bank.example/fints', blz: '12030000', user: 'erika' });
    expect(saved).toMatchObject([{ id, bankName: 'Testbank', blz: '12030000', userId: 'erika', pin: '12345', tanMethodId: 921 }]);
    expect(saved[0]!.info.upd?.bankAccounts).toHaveLength(4);

    questions = [];
    const { snapshot, problems } = await bank.fetch(() => undefined, session());
    expect(snapshot.accounts.map((a) => [a.name, a.type, a.balance, a.source])).toEqual([
      ['Testgiro', 'giro', 123456, { kind: 'bank', provider: 'fints', connectionId: id }],
      ['Testdepot', 'depot', 335050, { kind: 'bank', provider: 'fints', connectionId: id }],
      ['Testkarte', 'kreditkarte', -9990, { kind: 'bank', provider: 'fints', connectionId: id }],
    ]);
    expect(snapshot.accounts[0]).toMatchObject({ iban: 'DE02120300000000202051', overdraft: 50000, holder: 'Erika Muster', group: 'Testbank' });
    expect(problems).toEqual(['Testbank, Gesperrt: Die Bank meldet: Konto für diesen Zugang nicht freigeschaltet. (9010)']);
    // Der erste Abruf reicht ein Jahr zurück, dafür will die Bank eine Freigabe.
    expect(questions.map((q) => q.kind)).toEqual(['freigabe', 'freigabe']);
    const giro = snapshot.transactions.filter((t) => t.accountId === snapshot.accounts[0]!.id);
    expect(giro.map((t) => [t.amount, t.name, t.purpose, t.endToEndId])).toEqual([[-4250, 'Bäckerei Krume', 'Danke für Ihren Einkauf', undefined], [-4250, 'Bäckerei Krume', 'Danke für Ihren Einkauf', undefined], [250000, 'Arbeitgeber GmbH', 'Gehalt', undefined]]);
    expect(new Set(snapshot.transactions.map((t) => t.id)).size).toBe(4);
    expect(snapshot.holdings.map((h) => [h.name, h.isin, h.quantity, h.value, h.entryQuote])).toEqual([['Welt ETF', 'IE00B4L5Y983', 25, 250050, 80], ['Software AG Beispiel', 'DE0007164600', 5, 85000, undefined]]);

    // Der nächste Abruf liest nur die letzten Tage neu, ohne Freigabe, und liefert dieselben Kennungen.
    questions = [];
    const again = await bank.fetch(() => snapshot.at, session());
    expect(questions).toEqual([]);
    expect(again.snapshot.transactions.map((t) => t.id)).toEqual(snapshot.transactions.map((t) => t.id));
    const data = reduce(reduce(emptyData(), { type: 'bank', snapshot }), { type: 'bank', snapshot: again.snapshot });
    expect([data.accounts.length, data.transactions.length, data.holdings.length]).toEqual([3, 4, 2]);
    expect(paymentProblems({ accountId: snapshot.accounts[0]!.id, kind: 'ueberweisung', instant: false, orders: [{ name: 'A', iban: 'DE89370400440532013000', amount: 100, purpose: '' }] }, data)).toEqual(['Über die direkte Bankverbindung (FinTS) kann HoneyHoney noch nicht senden.']);

    await bank.disconnect(id);
    expect(saved).toEqual([]);
  });

  it('fragt bei chipTAN nach Gerät und TAN und speichert die PIN nur auf Wunsch', async () => {
    const bank = make();
    await bank.connect({ ...login, savePin: false }, session({ wahl: '910', 'Testbank: Gerät wählen': 'Karte 2', tan: '111111' }));
    expect(questions.map((q) => [q.kind, q.title])).toEqual([['wahl', 'Testbank: TAN-Verfahren wählen'], ['wahl', 'Testbank: Gerät wählen'], ['tan', 'Testbank: TAN eingeben']]);
    expect(saved[0]).toMatchObject({ tanMethodId: 910, tanMedia: 'Karte 2' });
    expect(saved[0]!.pin).toBeUndefined();

    questions = [];
    const { snapshot } = await make(saved).fetch(() => new Date().toISOString(), session({ pin: '12345' }));
    expect(questions.map((q) => q.kind)).toEqual(['pin']);
    expect(snapshot.accounts).toHaveLength(3);
    expect(calls('balance')[0]).toMatchObject({ url: 'https://bank.example/fints' });
  });

  it('sendet eine abgelehnte PIN kein zweites Mal', async () => {
    await expect(make().connect({ ...login, pin: 'falsch' }, session())).rejects.toThrow('Die Bank meldet: PIN falsch. Zugang nicht gesperrt. (9942)');
    expect(state.logins).toBe(1);
    expect(saved).toEqual([]);

    await make().connect(login, session({ wahl: '921' }));
    state.calls.length = 0;
    const { snapshot, problems } = await make(saved.map((c) => ({ ...c, pin: 'falsch' }))).fetch(() => undefined, session());
    expect(problems).toEqual(['Testbank: Die Bank meldet: PIN falsch. Zugang nicht gesperrt. (9942)']);
    expect(snapshot.accounts).toEqual([]);
    expect(state.calls).toHaveLength(1);
  });

  it('meldet mit der echten Bibliothek verständlich, wenn die Bank nicht antwortet', async () => {
    const real = new Fints({ productId: 'TESTPRODUKT', connections: [] }, { version: '1.0', save: async () => {} });
    await expect(real.connect({ ...login, url: 'https://127.0.0.1:1/fints' }, session())).rejects.toThrow(/Die Bank ist nicht erreichbar oder antwortet unverständlich/);
  });

  it('prüft die Angaben, bevor etwas an die Bank geht', async () => {
    await expect(make().connect({ ...login, url: 'http://bank.example' }, session())).rejects.toThrow('https://');
    await expect(make().connect({ ...login, blz: '1234' }, session())).rejects.toThrow('acht Ziffern');
    await expect(make().connect(login, session({ wahl: '910', 'Testbank: Gerät wählen': 'Karte 1', tan: '000000' }))).rejects.toThrow('TAN falsch');
    expect(saved).toEqual([]);
  });
});
