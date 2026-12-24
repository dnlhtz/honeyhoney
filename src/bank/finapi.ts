import { randomBytes, randomUUID } from 'node:crypto';
import type { Account, AccountType, Holding, Payment, PaymentKind, Tx } from '../core/types.ts';
import type { BankSnapshot } from '../core/store.ts';
import { toCents } from '../core/format.ts';
import { addDays } from '../core/dates.ts';
import { BankError, type BankProvider, type BankSession, type FormOutcome } from './provider.ts';

export interface FinApiConfig {
  environment: 'sandbox' | 'live';
  clientId: string;
  clientSecret: string;
  user?: { id: string; password: string };
}

export const HOSTS = {
  sandbox: { access: 'https://sandbox.finapi.io', form: 'https://webform-sandbox.finapi.io' },
  live: { access: 'https://live.finapi.io', form: 'https://webform-live.finapi.io' },
};

interface Options {
  /** Muss die Zugangsdaten dauerhaft sichern, bevor sie benutzt werden. */
  saveUser(user: { id: string; password: string }): Promise<void>;
  fetch?: typeof fetch;
  hosts?: { access: string; form: string };
  pollMs?: number;
  timeoutMs?: number;
}

interface ApiAccount {
  id: number; bankConnectionId: number; accountName?: string; iban?: string; accountNumber: string; accountHolderName?: string;
  accountCurrency?: string; accountType: string; balance?: number; overdraft?: number;
  interfaces?: { lastSuccessfulUpdate?: string }[];
}
interface ApiTx {
  id: number; accountId: number; valueDate: string; bankBookingDate: string; amount: number; currency?: string; purpose?: string;
  counterpartName?: string; counterpartIban?: string; counterpartBic?: string; counterpartMandateReference?: string;
  counterpartCreditorId?: string; endToEndReference?: string; type?: string;
}
interface ApiSecurity {
  id: number; accountId: number; name?: string; isin?: string; wkn?: string; quote?: number; quoteCurrency?: string; quoteDate?: string;
  quantityNominal?: number; marketValue?: number; entryQuote?: number; profitOrLoss?: number;
}
interface ApiConnection { id: number; name?: string; updateStatus: string; bank: { name: string } }
interface Paged { paging: { page: number; pageCount: number } }
interface WebForm { id: string; url: string; status: string; payload?: { paymentId?: number; standingOrderId?: number; errorCode?: string; errorMessage?: string } }
interface Task { id: string; status: string; payload: { webForm?: { id: string; url: string } | null; errorCode?: string; errorMessage?: string } }

const TYPES: Record<string, AccountType> = {
  Checking: 'giro', Savings: 'spar', CreditCard: 'kreditkarte', Security: 'depot', Loan: 'darlehen', Bausparen: 'spar', Membership: 'sonstige',
};

const FAILED = 'Die Bank hat den Vorgang nicht abgeschlossen.';

export class FinApi implements BankProvider {
  private tokens = new Map<'client' | 'user', { value: string; until: number }>();
  private http: typeof fetch;
  private hosts: { access: string; form: string };
  private pollMs: number;
  private timeoutMs: number;

  constructor(private config: FinApiConfig, private options: Options) {
    this.http = options.fetch ?? fetch;
    this.hosts = options.hosts ?? HOSTS[config.environment];
    this.pollMs = options.pollMs ?? 3000;
    this.timeoutMs = options.timeoutMs ?? 20 * 60_000;
  }

  /** Prüft Client-ID und Secret, ohne etwas anzulegen. */
  async check(): Promise<void> {
    await this.token('client');
  }

  private async token(kind: 'client' | 'user'): Promise<string> {
    const cached = this.tokens.get(kind);
    if (cached && cached.until > Date.now()) return cached.value;
    const { clientId, clientSecret } = this.config;
    const body = new URLSearchParams({ client_id: clientId, client_secret: clientSecret });
    if (kind === 'client') body.set('grant_type', 'client_credentials');
    else {
      const user = await this.user();
      body.set('grant_type', 'password');
      body.set('username', user.id);
      body.set('password', user.password);
    }
    const res = await this.send(`${this.hosts.access}/api/v2/oauth/token`, { method: 'POST', body });
    if (!res.ok) {
      if (res.status === 400 || res.status === 401) {
        throw new BankError(kind === 'client'
          ? 'finAPI kennt diese Client-ID oder das Secret nicht. Prüfe beide in den Einstellungen und auch, ob Sandbox oder Live gewählt ist.'
          : 'finAPI hat die Anmeldung dieses Tresors abgelehnt. Prüfe in den Einstellungen, ob Sandbox oder Live gewählt ist.');
      }
      throw await failure(res);
    }
    const json = (await res.json()) as { access_token: string; expires_in?: number };
    this.tokens.set(kind, { value: json.access_token, until: Date.now() + ((json.expires_in ?? 600) - 60) * 1000 });
    return json.access_token;
  }

  /** Jeder Tresor hat genau einen finAPI-Nutzer; er entsteht beim ersten Zugriff. */
  private async user(): Promise<{ id: string; password: string }> {
    if (this.config.user) return this.config.user;
    const user = { id: randomUUID(), password: randomBytes(16).toString('hex') };
    await this.call('POST', `${this.hosts.access}/api/v2/users`, { ...user, isAutoUpdateEnabled: false }, 'client');
    await this.options.saveUser(user);
    this.config = { ...this.config, user };
    return user;
  }

  private async send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.http(url, { ...init, signal: AbortSignal.timeout(60_000) });
    } catch (e) {
      throw new BankError('finAPI ist nicht erreichbar. Prüfe die Internetverbindung.', { cause: e });
    }
  }

  private async call<T>(method: string, url: string, body?: unknown, as: 'client' | 'user' = 'user'): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.send(url, {
        method,
        headers: { Authorization: `Bearer ${await this.token(as)}`, 'X-Request-Id': randomUUID(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      // 401 heißt: gar nicht erst bearbeitet. Einmal mit frischem Token wiederholen ist auch bei Zahlungen sicher.
      if (res.status === 401 && attempt === 0) {
        this.tokens.delete(as);
        continue;
      }
      if (!res.ok) throw await failure(res);
      return (res.status === 204 ? undefined : await res.json()) as T;
    }
  }

  private access = <T>(method: string, path: string, body?: unknown) => this.call<T>(method, `${this.hosts.access}/api/v2/${path}`, body);
  private form = <T>(method: string, path: string, body?: unknown) => this.call<T>(method, `${this.hosts.form}/api/${path}`, body);

  private async pages<T extends Paged>(path: string): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; ; page++) {
      const result = await this.access<T>('GET', `${path}${path.includes('?') ? '&' : '?'}page=${page}&perPage=500`);
      out.push(result);
      if (page >= result.paging.pageCount) return out;
    }
  }

  /** Fragt nach, bis `done` etwas liefert. Einzelne Netzfehler beenden das Warten nicht. */
  private async poll<T, R>(load: () => Promise<T>, done: (value: T) => R | undefined, signal: AbortSignal): Promise<R> {
    const end = Date.now() + this.timeoutMs;
    let misses = 0;
    while (Date.now() < end) {
      if (signal.aborted) throw new BankError('Das Warten auf die Bank wurde beendet.');
      try {
        const result = done(await load());
        if (result !== undefined) return result;
        misses = 0;
      } catch (e) {
        if (++misses >= 5) throw e;
      }
      await wait(this.pollMs, signal);
    }
    throw new BankError('Die Bank hat nicht rechtzeitig geantwortet.');
  }

  private waitForForm(id: string, kind: PaymentKind, signal: AbortSignal): Promise<FormOutcome> {
    return this.poll(() => this.form<WebForm>('GET', `webForms/${id}`), (f) => outcome(f, kind), signal);
  }

  async connect(session: BankSession): Promise<void> {
    const form = await this.form<WebForm>('POST', 'webForms/bankConnectionImport', this.config.environment === 'sandbox' ? { allowTestBank: true } : {});
    session.open(form.url);
    const result = await this.waitForForm(form.id, 'ueberweisung', session.signal);
    if (result.state !== 'fertig') throw new BankError(result.message);
  }

  async refresh(session: BankSession): Promise<string[]> {
    const { connections } = await this.access<{ connections: ApiConnection[] }>('GET', 'bankConnections');
    const problems: string[] = [];
    // Nacheinander, damit nie zwei Anmeldeseiten gleichzeitig aufgehen.
    for (const c of connections) {
      if (session.signal.aborted) break;
      try {
        const task = await this.form<Task>('POST', 'tasks/backgroundUpdate', { bankConnectionId: c.id });
        const finished = await this.poll(
          () => this.form<Task>('GET', `tasks/${task.id}`),
          (t) => (['COMPLETED', 'COMPLETED_WITH_ERROR', 'WEB_FORM_REQUIRED'].includes(t.status) ? t : undefined),
          session.signal,
        );
        if (finished.status === 'WEB_FORM_REQUIRED' && finished.payload.webForm) {
          session.open(finished.payload.webForm.url);
          const result = await this.waitForForm(finished.payload.webForm.id, 'ueberweisung', session.signal);
          if (result.state !== 'fertig') throw new BankError(result.message);
        } else if (finished.status !== 'COMPLETED') throw new BankError(finished.payload.errorMessage ?? FAILED);
      } catch (e) {
        problems.push(`${c.name ?? c.bank.name}: ${e instanceof Error ? e.message : FAILED}`);
      }
    }
    return problems;
  }

  async snapshot(since?: string): Promise<BankSnapshot> {
    const at = new Date().toISOString();
    const never = new AbortController().signal;
    const connections = await this.poll(
      () => this.access<{ connections: ApiConnection[] }>('GET', 'bankConnections'),
      (r) => (r.connections.every((c) => c.updateStatus === 'READY') ? r.connections : undefined),
      never,
    );
    // Nach Importtag statt Buchungstag: So kommen auch nachträglich gebuchte Umsätze mit. Ein Tag Überlappung für Zeitzonen.
    const filter = since ? `&minImportDate=${addDays(since.slice(0, 10), -1)}` : '';
    const [{ accounts }, transactions, securities] = await Promise.all([
      this.access<{ accounts: ApiAccount[] }>('GET', 'accounts'),
      // bankView: Aufteilungen macht die App selbst, hier zählen die Buchungen, wie die Bank sie kennt.
      this.pages<Paged & { transactions: ApiTx[] }>(`transactions?view=bankView&order=id,asc${filter}`),
      this.pages<Paged & { securities: ApiSecurity[] }>('securities'),
    ]);
    const banks = new Map(connections.map((c) => [c.id, c.name ?? c.bank.name]));
    return {
      at,
      accounts: accounts.map((a) => toAccount(a, banks.get(a.bankConnectionId) ?? 'Bank', at)),
      transactions: transactions.flatMap((p) => p.transactions).map(toTx),
      holdings: securities.flatMap((p) => p.securities).map(toHolding),
    };
  }

  async disconnect(connectionId: number): Promise<void> {
    await this.access('DELETE', `bankConnections/${connectionId}`);
  }

  async submit(payment: Payment, remoteAccountId: number, session: BankSession, started: (formId: string) => Promise<void>): Promise<FormOutcome> {
    const { path, body } = paymentRequest(payment, remoteAccountId, this.config.environment === 'sandbox');
    const form = await this.form<WebForm>('POST', path, body);
    // Erst sichern, dann öffnen: Stürzt die App ab, lässt sich das Ergebnis später noch abfragen.
    await started(form.id);
    session.open(form.url);
    try {
      return await this.withStatus(payment.kind, await this.waitForForm(form.id, payment.kind, session.signal));
    } catch (e) {
      return { state: 'unklar', message: `${e instanceof Error ? e.message : FAILED} Prüfe den Status, bevor du erneut sendest.` };
    }
  }

  async checkForm(formId: string, kind: PaymentKind): Promise<FormOutcome> {
    const result = outcome(await this.form<WebForm>('GET', `webForms/${formId}`), kind);
    return result ? this.withStatus(kind, result) : { state: 'unklar', message: 'Die Freigabe ist bei der Bank noch offen.' };
  }

  private async withStatus(kind: PaymentKind, result: FormOutcome): Promise<FormOutcome> {
    if (result.state !== 'fertig' || !result.remoteId) return result;
    try {
      const { status, message } = await this.paymentStatus(kind, result.remoteId);
      if (status === 'NOT_SUCCESSFUL' || status === 'DISCARDED') return { state: 'fehler', message: message ?? 'Die Bank hat den Auftrag abgelehnt.' };
      return { ...result, bankStatus: status };
    } catch {
      return result;
    }
  }

  async paymentStatus(kind: PaymentKind, remoteId: number): Promise<{ status: string; message?: string }> {
    const path = kind === 'dauerauftrag' ? 'standingOrders' : 'payments';
    const result = await this.access<Record<string, { status: string; bankMessage?: string }[]>>('GET', `${path}?ids=${remoteId}`);
    const item = result[path]?.[0];
    if (!item) throw new BankError('finAPI kennt diesen Auftrag nicht mehr.');
    return { status: item.status, message: item.bankMessage };
  }
}

function outcome(form: WebForm, kind: PaymentKind): FormOutcome | undefined {
  switch (form.status) {
    case 'COMPLETED': return { state: 'fertig', remoteId: (kind === 'dauerauftrag' ? form.payload?.standingOrderId : form.payload?.paymentId) ?? undefined };
    case 'COMPLETED_WITH_ERROR': return { state: 'fehler', message: form.payload?.errorMessage ?? FAILED };
    case 'ABORTED': return { state: 'abgebrochen', message: 'Du hast den Vorgang auf der Bankseite abgebrochen.' };
    case 'EXPIRED': return { state: 'abgebrochen', message: 'Die Bankseite ist abgelaufen, bevor der Vorgang fertig war.' };
    default: return undefined;
  }
}

/** Übersetzt einen Auftrag in die Anfrage an Web Form 2.0. */
export function paymentRequest(p: Payment, accountId: number, testBanks: boolean): { path: string; body: unknown } {
  const amount = (cents: number) => ({ value: cents / 100, currency: 'EUR' });
  const common = (o: Payment['orders'][number]) => ({ amount: amount(o.amount), purpose: o.purpose || undefined, endToEndId: o.endToEndId || undefined });
  const party = (o: Payment['orders'][number]) => ({ name: o.name, iban: o.iban.replace(/\s/g, '').toUpperCase() });
  if (p.kind === 'dauerauftrag') {
    return {
      path: 'webForms/standingOrder',
      body: {
        ...common(p.orders[0]!), recipient: party(p.orders[0]!), sender: { accountId }, startDate: p.date, endDate: p.endDate || undefined,
        frequency: p.frequency, allowTestBank: testBanks || undefined,
      },
    };
  }
  if (p.kind === 'lastschrift') {
    return {
      path: 'webForms/directDebitWithAccountId',
      body: {
        receiver: { accountId }, executionDate: p.date, directDebitType: p.debitType ?? 'BASIC', sequenceType: p.sequence ?? 'OOFF',
        orders: p.orders.map((o) => ({ ...common(o), payer: party(o), mandateId: o.mandateId, mandateDate: o.mandateDate, creditorId: p.creditorId })),
      },
    };
  }
  return {
    path: 'webForms/paymentWithAccountId',
    body: { sender: { accountId }, executionDate: p.date || undefined, instantPayment: p.instant || undefined, orders: p.orders.map((o) => ({ ...common(o), recipient: party(o) })) },
  };
}

function toAccount(a: ApiAccount, bankName: string, at: string): Account {
  return {
    id: `finapi-${a.id}`,
    name: a.accountName || `Konto ${a.accountNumber.slice(-4)}`,
    bankName,
    type: TYPES[a.accountType] ?? 'sonstige',
    currency: a.accountCurrency ?? 'EUR',
    iban: a.iban,
    holder: a.accountHolderName,
    group: bankName,
    inTotal: true,
    balance: toCents(a.balance ?? 0),
    overdraft: a.overdraft === undefined ? undefined : toCents(a.overdraft),
    updatedAt: a.interfaces?.map((i) => i.lastSuccessfulUpdate).filter((d) => d !== undefined).sort().at(-1) ?? at,
    source: { kind: 'bank', provider: 'finapi', connectionId: a.bankConnectionId, remoteId: a.id },
  };
}

function toTx(t: ApiTx): Tx {
  return {
    id: `finapi-${t.id}`,
    accountId: `finapi-${t.accountId}`,
    remoteId: t.id,
    date: t.bankBookingDate.slice(0, 10),
    valueDate: t.valueDate.slice(0, 10),
    amount: toCents(t.amount),
    currency: t.currency ?? 'EUR',
    name: t.counterpartName ?? '',
    purpose: t.purpose ?? '',
    iban: t.counterpartIban,
    bic: t.counterpartBic,
    bookingText: t.type,
    endToEndId: t.endToEndReference,
    mandateId: t.counterpartMandateReference,
    creditorId: t.counterpartCreditorId,
    done: false,
  };
}

function toHolding(s: ApiSecurity): Holding {
  return {
    id: `finapi-${s.id}`,
    accountId: `finapi-${s.accountId}`,
    name: s.name ?? s.isin ?? 'Wertpapier',
    isin: s.isin,
    wkn: s.wkn,
    quantity: s.quantityNominal ?? 0,
    quote: s.quote,
    quoteCurrency: s.quoteCurrency,
    quoteDate: s.quoteDate?.slice(0, 10),
    entryQuote: s.entryQuote,
    value: toCents(s.marketValue ?? 0),
    profit: s.profitOrLoss === undefined ? undefined : toCents(s.profitOrLoss),
  };
}

async function failure(res: Response): Promise<BankError> {
  const json = (await res.json().catch(() => undefined)) as { errors?: { message?: string }[] } | undefined;
  const detail = json?.errors?.[0]?.message;
  return new BankError(`finAPI meldet einen Fehler (${res.status})${detail ? `: ${detail}` : '.'}`);
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });
}
