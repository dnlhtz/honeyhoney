import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Payment } from '../src/core/types.ts';
import { EnableBanking, type BankLink } from '../src/bank/enablebanking.ts';
import { startFakeBank, tx, type FakeBank } from './fake-bank.mjs';

let bank: FakeBank;
let links: BankLink[];
let opened: string[];
beforeEach(async () => { bank = await startFakeBank(); links = []; opened = []; });
afterEach(() => bank.close());

const make = (over: { applicationId?: string; privateKey?: string } = {}) => new EnableBanking(
  { applicationId: bank.applicationId, privateKey: bank.privateKey, redirectUrl: 'https://localhost/honeyhoney', links, ...over },
  { saveLinks: async (l) => { links = l; }, host: bank.url },
);
const session = (query?: Record<string, string>) => ({
  signal: new AbortController().signal,
  authorize: async (url: string) => { opened.push(url); return new URL(bank.approve(url, query)); },
  ask: async () => '',
});
const never = () => undefined;
const testbank = { name: 'Testbank', country: 'DE' };
const connected = async () => { const api = make(); await api.connect(testbank, false, session()); opened = []; return api; };
const payment: Payment = { id: 'p', createdAt: '', status: 'entwurf', kind: 'ueberweisung', accountId: 'eb-hash1', instant: false, orders: [{ name: 'A', iban: 'DE89 3704 0044 0532 0130 00', amount: 1905, purpose: 'Test' }] };
const last = (path: string) => bank.state.requests.filter((r) => r.path.startsWith(path)).at(-1)!;
const pay = (api: EnableBanking, over: Partial<Payment> = {}, s = session()) => api.submit({ ...payment, ...over }, 'DE89370400440532013000', links[0]!.id, s, async () => {});

describe('Enable Banking', () => {
  it('erklärt falsche Zugangsdaten', async () => {
    await expect(make({ applicationId: 'falsch' }).check()).rejects.toThrow(/Anwendungs-ID/);
    await expect(make({ privateKey: 'kein Schlüssel' }).check()).rejects.toThrow(/\.pem/);
    await make().check();
  });

  it('verbindet eine Bank und holt alle Seiten', async () => {
    const api = await connected();
    const { snapshot, problems } = await api.fetch(never, session());
    expect(problems).toEqual([]);
    expect(snapshot.accounts).toMatchObject([{ id: 'eb-hash1', name: 'Testkonto', type: 'giro', balance: 123_456, group: 'Testbank', iban: 'DE89370400440532013000' }]);
    expect(snapshot.transactions.map((t) => [t.amount, t.name])).toEqual([[-1234, 'Laden Eins'], [250_010, 'Firma Zwei'], [-7, 'Drei']]);
    expect(last('/accounts/').query.strategy).toBe('longest');
  });

  it('erkennt bekannte Umsätze wieder und hält gleiche auseinander', async () => {
    bank.state.transactions.push(tx('2026-01-20', -2, 'Kiosk', 'Kaffee'), tx('2026-01-20', -2, 'Kiosk', 'Kaffee'), tx('2026-01-20', -2, 'Kiosk', 'Kaffee', 'x'), tx('2026-01-20', -2, 'Kiosk', 'Kaffee', 'x'));
    const api = await connected();
    const all = (await api.fetch(never, session())).snapshot.transactions;
    expect(new Set(all.map((t) => t.id)).size).toBe(7);
    // Neue Zustimmung, anderer Zeitraum: gleiche Kennungen.
    await api.connect(testbank, false, session());
    const later = (await api.fetch(() => '2026-01-25T08:00:00Z', session())).snapshot.transactions;
    expect(last('/accounts/').query.date_from).toBe('2026-01-15');
    expect(later.map((t) => t.id)).toEqual(all.slice(3).map((t) => t.id));
  });

  it('lässt vorgemerkte Umsätze weg und meldet Umsätze ohne Datum', async () => {
    bank.state.transactions.push({ ...tx('2026-01-21', -5, 'Vorgemerkt', ''), status: 'PDNG' }, { ...tx('2026-01-21', -5, 'Ohne Tag', ''), booking_date: null, value_date: null });
    const { snapshot, problems } = await (await connected()).fetch(never, session());
    expect(snapshot.transactions).toHaveLength(3);
    expect(problems).toEqual(['Testbank: 1 Umsätze ohne Datum wurden ausgelassen.']);
  });

  it('weicht aus, wenn der Zeitraum der Bank zu früh beginnt', async () => {
    const api = await connected();
    bank.state.tooEarly = true;
    expect((await api.fetch(() => '2026-01-10', session())).snapshot.transactions).toHaveLength(3);
  });

  it('erneuert eine abgelaufene Zustimmung und behält Verbindung und Konto', async () => {
    const api = await connected();
    const { id, sessionId } = links[0]!;
    bank.state.valid = false;
    const { snapshot, problems } = await api.fetch(never, session());
    expect([problems, opened.length, snapshot.accounts[0]!.id]).toEqual([[], 1, 'eb-hash1']);
    expect(links).toHaveLength(1);
    expect(links[0]!.id).toBe(id);
    expect(links[0]!.sessionId).not.toBe(sessionId);
  });

  it('meldet Sperren der Bank, ohne den Abruf abzubrechen', async () => {
    const api = await connected();
    bank.state.rateLimited = true;
    const { snapshot, problems } = await api.fetch(never, session());
    expect(snapshot.accounts).toEqual([]);
    expect(problems[0]).toMatch(/^Testbank: .*sechs Stunden/);
  });

  it('nimmt nur die Antwort auf die eigene Anfrage an', async () => {
    await expect(make().connect(testbank, false, session({ state: 'fremd', code: 'code-1' }))).rejects.toThrow(/anderen Vorgang/);
    expect(links).toEqual([]);
    expect(bank.state.requests.some((r) => r.path === '/sessions')).toBe(false);
  });

  it('trennt eine Bank, auch wenn die Zustimmung schon weg ist', async () => {
    const api = await connected();
    bank.state.sessions.clear();
    await api.disconnect(links[0]!.id);
    expect(links).toEqual([]);
  });

  it('sendet eine Überweisung und merkt sie sich vor dem Öffnen', async () => {
    const api = await connected();
    const order: string[] = [];
    const s = { ...session(), authorize: async (url: string) => { order.push('offen'); return new URL(bank.approve(url)); } };
    const result = await api.submit({ ...payment, date: '2027-01-04' }, 'DE89370400440532013000', links[0]!.id, s, async (id) => { order.push(id); });
    expect([order, result]).toEqual([['pay-1', 'offen'], { state: 'fertig', pending: true }]);
    expect(bank.state.requests.find((r) => r.path === '/payments')!.body).toMatchObject({
      payment_type: 'SEPA', aspsp: testbank, psu_type: 'personal',
      payment_request: {
        credit_transfer_transaction: [{ instructed_amount: { currency: 'EUR', amount: '19.05' }, beneficiary: { creditor: { name: 'A' }, creditor_account: { scheme_name: 'IBAN', identification: 'DE89370400440532013000' } }, remittance_information: ['Test'], requested_execution_date: '2027-01-04' }],
        debtor_account: { scheme_name: 'IBAN', identification: 'DE89370400440532013000' },
      },
    });
  });

  it('unterscheidet ausgeführt, abgelehnt und unklar', async () => {
    const api = await connected();
    bank.state.paymentStatus = 'ACSC';
    expect(await pay(api)).toEqual({ state: 'fertig', pending: false });
    bank.state.paymentStatus = 'RJCT';
    expect(await pay(api)).toEqual({ state: 'fehler', message: 'Limit überschritten' });
    bank.state.paymentStatus = 'RCVD';
    const stopped = { ...session(), authorize: () => Promise.reject(new Error('Beendet.')) };
    expect(await pay(api, {}, stopped)).toMatchObject({ state: 'unklar', message: expect.stringMatching(/^Beendet\. /) });
    // Abgebrochen gewartet, aber bei der Bank doch freigegeben.
    bank.state.paymentStatus = 'ACCP';
    expect(await pay(api, {}, stopped)).toEqual({ state: 'fertig', pending: true });
  });

  it('sendet nichts, was die Bank nicht kann', async () => {
    const api = await connected();
    await expect(pay(api, { instant: true })).rejects.toThrow(/keine Echtzeitüberweisungen/);
    await expect(pay(api, { kind: 'dauerauftrag' })).rejects.toThrow(/nur einzelne/);
    expect(bank.state.requests.some((r) => r.path === '/payments')).toBe(false);
  });

  it('öffnet keine Freigabe, wenn das Sichern scheitert', async () => {
    const api = await connected();
    await expect(api.submit(payment, 'DE89370400440532013000', links[0]!.id, session(), () => Promise.reject(new Error('Platte voll')))).rejects.toThrow('Platte voll');
    expect(opened).toEqual([]);
  });
});
