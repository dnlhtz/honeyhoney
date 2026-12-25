import { beforeEach, describe, expect, it } from 'vitest';
import { buildPain001 } from 'lib-fints';
import { Fints, type FintsConnection } from '../src/bank/fints.ts';
import type { Payment } from '../src/core/types.ts';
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

beforeEach(() => { saved = []; questions = []; state.calls.length = 0; state.logins = 0; state.transfers.length = 0; });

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
    expect(paymentProblems({ accountId: snapshot.accounts[0]!.id, kind: 'ueberweisung', instant: false, orders: [{ name: 'A', iban: 'DE89370400440532013000', amount: 100, purpose: '' }] }, data)).toEqual([]);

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

describe('Überweisung über FinTS', () => {
  const IBAN = 'DE02120300000000202051';
  const pay = (name: string, more: Partial<Payment['orders'][number]> = {}): Payment => ({
    id: 'p1', createdAt: '2026-12-25T08:00:00Z', status: 'entwurf', kind: 'ueberweisung', accountId: 'a', instant: false,
    orders: [{ name, iban: 'DE89370400440532013000', amount: 1234, purpose: 'Rechnung 7', ...more }],
  });
  const connected = async () => {
    const id = await make().connect(login, session({ wahl: '921' }));
    questions = [];
    state.calls.length = 0;
    return id;
  };

  it('sendet nach Freigabe in der App, wenn der Name zur IBAN passt', async () => {
    const id = await connected();
    const order: string[] = [];
    const result = await make(saved).submit(pay('Max Mustermann'), IBAN, id, session(), async (ref) => { order.push(`gesichert ${ref}`); });
    expect(result).toEqual({ state: 'fertig', pending: false });
    expect(questions.map((q) => [q.kind, q.title])).toEqual([['freigabe', 'Testbank: Überweisung freigeben'], ['freigabe', 'Testbank: Überweisung freigeben']]);
    const sent = calls('transfer')[0]!;
    expect(sent).toMatchObject({ account: '1001', payee: 'Max Mustermann', iban: 'DE89370400440532013000', amount: 12.34, purpose: 'Rechnung 7' });
    expect(sent.endToEndId).toMatch(/^[0-9a-f]{32}$/);
    // Die Referenz ist gesichert, bevor der Auftrag zur Bank geht.
    expect(order).toEqual([`gesichert ${sent.endToEndId}`]);
    expect(state.calls.map((c) => c.name)).toEqual(['transfer', 'transferTan', 'transferTan']);
    expect(state.transfers).toHaveLength(1);

    // Die Bank bucht mit der Referenz, daran lässt sich der Auftrag wiederfinden.
    const { snapshot } = await make(saved).fetch(() => new Date().toISOString(), session());
    expect(snapshot.transactions.find((t) => t.endToEndId === sent.endToEndId)).toMatchObject({ amount: -1234, name: 'Max Mustermann' });
  });

  it('fragt bei abweichendem Namen und sendet nur nach ausdrücklicher Entscheidung', async () => {
    const id = await connected();
    const no = await make(saved).submit(pay('M. Mustermann'), IBAN, id, session({ entscheidung: 'nein' }), async () => {});
    expect(no).toEqual({ state: 'fehler', message: 'Nicht gesendet. Die Überweisung wurde vor der Freigabe abgebrochen.' });
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatchObject({ kind: 'entscheidung', title: 'Testbank: Empfänger prüfen', options: [{ value: 'senden', label: 'Trotzdem senden' }, { value: 'nein', label: 'Nicht senden' }] });
    expect(questions[0]!.text).toBe([
      'Der Name „M. Mustermann“ passt nicht genau zu dieser IBAN. Bei der Bank des Empfängers lautet das Konto auf „Max Mustermann“.',
      'Hinweis der Testbank:', 'Bei Abweichungen haftet die Bank nicht.',
      'Sendest du trotzdem, kann das Geld bei jemand anderem ankommen. Deine Bank haftet dann nicht dafür.',
    ].join('\n'));
    expect(state.calls.map((c) => c.name)).toEqual(['transfer', 'cancel']);
    expect(state.transfers).toEqual([]);

    // Eine leere oder unerwartete Antwort zählt nicht als Zustimmung.
    expect((await make(saved).submit(pay('Fremde Person'), IBAN, id, session(), async () => {})).state).toBe('fehler');
    expect(questions[1]!.text).toMatch(/^Der Name „Fremde Person“ passt nicht zu dem Konto mit dieser IBAN\./);
    expect(state.transfers).toEqual([]);

    const yes = await make(saved).submit(pay('M. Mustermann', { endToEndId: 'RE-2026-7' }), IBAN, id, session({ entscheidung: 'senden' }), async () => {});
    expect(yes).toEqual({ state: 'fertig', pending: false });
    expect(state.transfers).toMatchObject([{ name: 'M. Mustermann', endToEndId: 'RE-2026-7' }]);
  });

  it('bricht bei der Bank ab, wenn der Nutzer während der Freigabe aufhört', async () => {
    const id = await connected();
    const stop: BankSession = { ...session(), ask: async (q) => { questions.push(q); throw new Error('beendet'); } };
    expect(await make(saved).submit(pay('Max Mustermann'), IBAN, id, stop, async () => {})).toMatchObject({ state: 'fehler' });
    expect(state.calls.map((c) => c.name)).toEqual(['transfer', 'cancel']);
    expect(state.transfers).toEqual([]);
  });

  it('meldet ein unklares Ergebnis, statt zu raten, und eine falsche TAN als Ablehnung', async () => {
    const id = await connected();
    const lost = await make(saved).submit(pay('Verloren'), IBAN, id, session(), async () => {});
    expect(lost.state).toBe('unklar');
    expect(lost).toMatchObject({ message: expect.stringMatching(/^Die Bank hat die Überweisung womöglich ausgeführt\. Prüfe die Umsätze/) });

    const chip = saved.map((c) => ({ ...c, tanMethodId: 910, tanMedia: 'Karte 1' }));
    expect(await make(chip).submit(pay('Max Mustermann'), IBAN, id, session({ tan: '000000' }), async () => {})).toEqual({ state: 'fehler', message: 'Die Bank meldet: TAN falsch. (9941)' });
    expect(await make(chip).submit(pay('Max Mustermann'), IBAN, id, session({ tan: '111111' }), async () => {})).toEqual({ state: 'fertig', pending: false });
  });

  it('gleicht ältere Bankangaben zuerst ab und sendet nichts ohne passendes Konto', async () => {
    const id = await connected();
    const old = structuredClone(saved);
    delete (old[0]!.info.bpd as { transfers?: boolean }).transfers;
    expect(await make(old).submit(pay('Max Mustermann'), IBAN, id, session(), async () => {})).toEqual({ state: 'fertig', pending: false });
    expect(state.calls.map((c) => c.name)).toEqual(['synchronize', 'tan', 'tan', 'transfer', 'transferTan', 'transferTan']);
    expect((saved[0]!.info.bpd as { transfers?: boolean }).transfers).toBe(true);

    state.calls.length = 0;
    let started = false;
    expect(await make(saved).submit(pay('Max Mustermann'), 'DE00000000000000000000', id, session(), async () => { started = true; })).toMatchObject({ state: 'fehler' });
    expect(await make(saved).submit(pay('Max Mustermann'), IBAN, 'weg', session(), async () => { started = true; })).toMatchObject({ state: 'fehler' });
    expect(await make(saved.map((c) => ({ ...c, pin: 'falsch' }))).submit(pay('Max Mustermann'), IBAN, id, session(), async () => {})).toEqual({ state: 'fehler', message: 'Die Bank meldet: PIN falsch. Zugang nicht gesperrt. (9942)' });
    expect(started).toBe(false);
    expect(calls('transferTan')).toEqual([]);
  });

  it('gibt Centbeträge so weiter, dass die echte Bibliothek sie unverändert in den Auftrag schreibt', () => {
    const debtor = { name: 'Erika Muster', iban: IBAN };
    for (const cents of [1, 10, 29, 57, 101, 1234, 99999, 100000, 123456789, ...Array.from({ length: 3000 }, (_, i) => i * 7 + 3)]) {
      const pain = buildPain001(debtor, { name: 'Max Mustermann', iban: 'DE89370400440532013000', amount: cents / 100, endToEndId: 'x' });
      expect(pain.controlSum).toBe((cents / 100).toFixed(2));
    }
  });

  it('lässt nur zu, was FinTS hier kann', async () => {
    const id = await connected();
    const { snapshot } = await make(saved).fetch(() => new Date().toISOString(), session());
    const data = reduce(emptyData(), { type: 'bank', snapshot });
    const accountId = snapshot.accounts[0]!.id;
    expect(snapshot.accounts[0]!.source).toMatchObject({ connectionId: id });
    const fields = { accountId, kind: 'ueberweisung' as const, instant: false, orders: pay('A').orders };
    expect(paymentProblems(fields, data, '2026-12-25')).toEqual([]);
    expect(paymentProblems({ ...fields, instant: true }, data, '2026-12-25')).toEqual(['Echtzeitüberweisungen gehen über die direkte Bankverbindung (FinTS) nicht.']);
    expect(paymentProblems({ ...fields, date: '2026-12-28' }, data, '2026-12-25')).toEqual(['Über die direkte Bankverbindung (FinTS) lassen sich Überweisungen nicht vorausplanen. Sie gehen sofort raus.']);
    expect(paymentProblems({ ...fields, kind: 'dauerauftrag', date: '2026-12-28', frequency: 'MONTHLY' }, data, '2026-12-25')).toContain('Daueraufträge und Lastschriften gehen über diesen Bankzugang nicht. Lege sie bei deiner Bank an.');
  });
});
