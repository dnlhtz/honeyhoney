import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Payment } from '../src/core/types.ts';
import { FinApi } from '../src/bank/finapi.ts';
import { startFakeFinapi, type FakeFinapi } from './fake-finapi.mjs';

let server: FakeFinapi;
let saved: { id: string; password: string } | undefined;
const opened: string[] = [];
beforeEach(async () => { server = await startFakeFinapi(); saved = undefined; opened.length = 0; });
afterEach(() => server.close());

const make = (over: { clientSecret?: string; timeoutMs?: number } = {}) => new FinApi(
  { environment: 'sandbox', clientId: 'test-client', clientSecret: over.clientSecret ?? 'test-secret', user: saved },
  { saveUser: async (u) => { saved = u; }, hosts: { access: server.url, form: server.url }, pollMs: 5, timeoutMs: over.timeoutMs },
);
const session = (signal = new AbortController().signal) => ({ signal, open: (url: string) => { opened.push(url); } });
const payment: Payment = { id: 'p', createdAt: '', status: 'entwurf', kind: 'ueberweisung', accountId: 'finapi-101', instant: true, orders: [{ name: 'A', iban: 'DE89 3704 0044 0532 0130 00', amount: 1999, purpose: 'Test' }] };
const last = (path: string) => server.state.requests.filter((r) => r.path === path).at(-1);

describe('finAPI', () => {
  it('erklärt falsche Zugangsdaten', async () => {
    await expect(make({ clientSecret: 'falsch' }).check()).rejects.toThrow(/Client-ID/);
  });

  it('legt einen Nutzer an, verbindet die Bank und holt alle Seiten', async () => {
    const api = make();
    await api.connect(session());
    expect(saved).toBeDefined();
    expect(opened).toEqual([`${server.url}/wf/form-1`]);
    const snap = await api.snapshot();
    expect(snap.accounts).toMatchObject([{ id: 'finapi-101', name: 'Testkonto', type: 'giro', balance: 123_456, group: 'finAPI Test Bank' }, { type: 'depot', name: 'Konto 9001' }]);
    expect(snap.transactions.map((t) => t.amount)).toEqual([-1234, 250_010, -7]);
    expect(snap.holdings).toMatchObject([{ value: 50_000, profit: 10_000 }]);
    // Ein neuer Start benutzt denselben Nutzer weiter.
    await make().snapshot('2026-01-10T08:00:00Z');
    expect(server.state.users).toHaveLength(1);
    expect(last('/api/v2/transactions')!.query).toMatchObject({ minImportDate: '2026-01-09', view: 'bankView', perPage: '500' });
  });

  it('erneuert ein abgelaufenes Token einmal', async () => {
    const api = make();
    await api.connect(session());
    server.state.rejectNextUserToken = true;
    expect((await api.snapshot()).accounts).toHaveLength(2);
  });

  it('öffnet beim Abruf nur dann eine Seite, wenn die Bank es verlangt', async () => {
    const api = make();
    await api.connect(session());
    opened.length = 0;
    expect(await api.refresh(session())).toEqual([]);
    expect(opened).toEqual([]);
    server.state.taskResult = 'WEB_FORM_REQUIRED';
    expect(await api.refresh(session())).toEqual([]);
    expect(opened).toHaveLength(1);
    server.state.taskResult = 'COMPLETED_WITH_ERROR';
    expect(await api.refresh(session())).toEqual(['finAPI Test Bank: Bank nicht erreichbar']);
  });

  it('sendet Überweisungen und merkt sich den Vorgang vor dem Öffnen', async () => {
    const order: string[] = [];
    const result = await make().submit(payment, 101, { ...session(), open: () => order.push('offen') }, async (id) => { order.push(id); });
    expect(order).toEqual(['form-1', 'offen']);
    expect(result).toEqual({ state: 'fertig', remoteId: 55, bankStatus: 'PENDING' });
    expect(last('/api/webForms/paymentWithAccountId')!.body).toEqual({ sender: { accountId: 101 }, instantPayment: true, orders: [{ amount: { value: 19.99, currency: 'EUR' }, purpose: 'Test', recipient: { name: 'A', iban: 'DE89370400440532013000' } }] });
  });

  it('sendet Daueraufträge und Lastschriften', async () => {
    const standing = await make().submit({ ...payment, kind: 'dauerauftrag', instant: false, date: '2027-01-01', frequency: 'MONTHLY' }, 101, session(), async () => {});
    expect(standing).toMatchObject({ state: 'fertig', remoteId: 77 });
    const debit = await make().submit({ ...payment, kind: 'lastschrift', instant: false, date: '2027-01-01', creditorId: 'DE98ZZZ09999999999', orders: [{ ...payment.orders[0]!, mandateId: 'M', mandateDate: '2026-01-01' }] }, 101, session(), async () => {});
    expect(debit.state).toBe('fertig');
  });

  it('unterscheidet abgelehnt, abgebrochen und unklar', async () => {
    const send = (api = make()) => api.submit(payment, 101, session(), async () => {});
    server.state.paymentStatus = 'NOT_SUCCESSFUL';
    expect(await send()).toEqual({ state: 'fehler', message: 'Limit überschritten' });
    server.state.formResult = 'COMPLETED_WITH_ERROR';
    expect(await send()).toEqual({ state: 'fehler', message: 'Konto gesperrt' });
    server.state.formResult = 'ABORTED';
    expect((await send()).state).toBe('abgebrochen');
    server.state.formResult = 'IN_PROGRESS';
    expect((await send(make({ timeoutMs: 30 }))).state).toBe('unklar');
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    expect((await make().submit(payment, 101, session(controller.signal), async () => {})).state).toBe('unklar');
  });

  it('öffnet keine Freigabe, wenn das Sichern scheitert', async () => {
    await expect(make().submit(payment, 101, session(), () => Promise.reject(new Error('Platte voll')))).rejects.toThrow('Platte voll');
    expect(opened).toEqual([]);
  });
});
