import { createHash, createPrivateKey, randomUUID, sign } from 'node:crypto';
import type { Account, AccountType, Payment, Tx } from '../core/types.ts';
import { normalizeIban, toCents } from '../core/format.ts';
import { addDays } from '../core/dates.ts';
import { BankError, type Bank, type BankProvider, type BankSession, type PaymentOutcome } from './provider.ts';

/** Eine erteilte Zustimmung bei einer Bank. */
export interface BankLink {
  id: string;
  name: string;
  country: string;
  business: boolean;
  sessionId: string;
  validUntil: string;
  /** `uid` gilt nur für diese Zustimmung, `hash` bleibt über alle Zustimmungen gleich. */
  accounts: ApiAccount[];
}

export interface EnableBankingConfig {
  applicationId: string;
  privateKey: string;
  /** Muss genau so bei Enable Banking eingetragen sein. */
  redirectUrl: string;
  links: BankLink[];
}

interface Options {
  /** Muss die Zustimmungen dauerhaft sichern. */
  saveLinks(links: BankLink[]): Promise<void>;
  fetch?: typeof fetch;
  host?: string;
}

interface ApiAccount {
  uid: string; identification_hash?: string; account_id?: { iban?: string } | null; name?: string | null; details?: string | null;
  product?: string | null; cash_account_type?: string; currency?: string; credit_limit?: Money | null;
}
interface Money { currency: string; amount: string }
interface ApiBank { name: string; country: string; psu_types?: string[]; maximum_consent_validity?: number; payments?: { payment_type?: string }[] }
interface ApiBalance { balance_type: string; balance_amount: Money }
interface Party { name?: string | null }
interface ApiTx {
  entry_reference?: string | null; transaction_amount: Money; credit_debit_indicator: 'CRDT' | 'DBIT'; status?: string;
  booking_date?: string | null; value_date?: string | null; transaction_date?: string | null; remittance_information?: string[] | null;
  creditor?: Party | null; debtor?: Party | null; creditor_account?: { iban?: string } | null; debtor_account?: { iban?: string } | null;
  creditor_agent?: { bic_fi?: string } | null; debtor_agent?: { bic_fi?: string } | null; bank_transaction_code?: { description?: string | null } | null;
}

const TYPES: Record<string, AccountType> = { CACC: 'giro', SVGS: 'spar', CARD: 'kreditkarte', LOAN: 'darlehen' };
/** Gebuchte Salden zuerst, damit Saldo und Umsätze zusammenpassen. */
const BALANCES = ['ITBD', 'CLBD', 'XPCD', 'ITAV', 'CLAV'];
const DAY = 86_400;
/** So lange lassen die meisten Banken eine Zustimmung höchstens gelten. */
const MAX_CONSENT = 180 * DAY;
/** Banken buchen manches rückwirkend. So viele Tage werden bei jedem Abruf erneut gelesen. */
const OVERLAP_DAYS = 10;

export class EnableBanking implements BankProvider {
  private http: typeof fetch;
  private host: string;
  private links: BankLink[];

  constructor(private config: EnableBankingConfig, private options: Options) {
    this.http = options.fetch ?? fetch;
    this.host = options.host ?? 'https://api.enablebanking.com';
    this.links = config.links;
  }

  /** Prüft Anwendungs-ID und Schlüssel, ohne etwas anzulegen. */
  async check(): Promise<void> {
    await this.aspsps('DE');
  }

  private token(): string {
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const body = `${encode({ typ: 'JWT', alg: 'RS256', kid: this.config.applicationId })}.${encode({ iss: 'enablebanking.com', aud: 'api.enablebanking.com', iat: now, exp: now + 3600 })}`;
    try {
      return `${body}.${sign('sha256', Buffer.from(body), createPrivateKey(this.config.privateKey)).toString('base64url')}`;
    } catch (e) {
      throw new BankError('Die Schlüsseldatei ist kein gültiger privater Schlüssel. Wähle die .pem-Datei, die du bei Enable Banking heruntergeladen hast.', { cause: e });
    }
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers = { Authorization: `Bearer ${this.token()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) };
    let res: Response;
    try {
      res = await this.http(`${this.host}/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(90_000) });
    } catch (e) {
      throw new BankError('Enable Banking ist nicht erreichbar. Prüfe die Internetverbindung.', { cause: e });
    }
    if (!res.ok) throw await failure(res);
    return (await res.json()) as T;
  }

  private async aspsps(country: string): Promise<ApiBank[]> {
    return (await this.call<{ aspsps: ApiBank[] }>('GET', `aspsps?country=${encodeURIComponent(country)}`)).aspsps;
  }

  private async aspsp(name: string, country: string): Promise<ApiBank> {
    const bank = (await this.aspsps(country)).find((b) => b.name === name);
    if (!bank) throw new BankError(`Enable Banking führt ${name} nicht mehr.`);
    return bank;
  }

  async banks(country: string): Promise<Bank[]> {
    return (await this.aspsps(country))
      .map((b) => ({ name: b.name, country: b.country, business: b.psu_types?.includes('business') ?? true, personal: b.psu_types?.includes('personal') ?? true }))
      .toSorted((a, b) => a.name.localeCompare(b.name, 'de'));
  }

  private async save(links: BankLink[]): Promise<void> {
    await this.options.saveLinks(links);
    this.links = links;
  }

  /** Schickt den Nutzer zur Bank und prüft, dass die Antwort zu genau dieser Anfrage gehört. */
  private async visit(url: string, state: string, session: BankSession): Promise<URLSearchParams> {
    const answer = (await session.authorize(url)).searchParams;
    if (answer.get('state') !== state) throw new BankError('Diese Adresse gehört zu einem anderen Vorgang. Beginne noch einmal von vorn.');
    if (answer.has('error')) throw new BankError(`Die Bank hat die Freigabe nicht erteilt${answer.get('error_description') ? `: ${answer.get('error_description')}` : '.'}`);
    return answer;
  }

  private async consent(id: string, name: string, country: string, business: boolean, session: BankSession): Promise<BankLink> {
    const { maximum_consent_validity: max } = await this.aspsp(name, country);
    const state = randomUUID();
    // Eine Stunde Abstand, damit eine abweichende Uhr die Höchstdauer nicht überschreitet.
    const validUntil = new Date(Date.now() + (Math.min(max || MAX_CONSENT, MAX_CONSENT) - 3600) * 1000).toISOString();
    const { url } = await this.call<{ url: string }>('POST', 'auth', {
      access: { valid_until: validUntil }, aspsp: { name, country }, state, redirect_url: this.config.redirectUrl, psu_type: business ? 'business' : 'personal',
    });
    const code = (await this.visit(url, state, session)).get('code');
    if (!code) throw new BankError('In der Adresse fehlt die Bestätigung der Bank. Kopiere sie vollständig.');
    const result = await this.call<{ session_id: string; accounts: ApiAccount[]; access?: { valid_until?: string } }>('POST', 'sessions', { code });
    if (!result.accounts.length) throw new BankError('Die Bank hat kein Konto freigegeben. Verknüpfe das Konto zuerst bei Enable Banking mit deiner Anwendung.');
    return { id, name, country, business, sessionId: result.session_id, validUntil: result.access?.valid_until ?? validUntil, accounts: result.accounts };
  }

  async connect(bank: Pick<Bank, 'name' | 'country'>, business: boolean, session: BankSession): Promise<string> {
    const link = await this.consent(randomUUID(), bank.name, bank.country, business, session);
    const now = new Set(link.accounts.map(accountId));
    // Dieselben Konten noch einmal verbunden: Die neue Zustimmung löst die alte ab.
    await this.save([...this.links.filter((l) => !l.accounts.every((a) => now.has(accountId(a)))), link]);
    return link.id;
  }

  async fetch(since: (accountId: string) => string | undefined, session: BankSession, only?: string) {
    const at = new Date().toISOString();
    const accounts: Account[] = [];
    const transactions: Tx[] = [];
    const problems: string[] = [];
    // Nacheinander, damit nie zwei Anmeldeseiten gleichzeitig aufgehen.
    for (const known of this.links) {
      if (session.signal.aborted) break;
      if (only && known.id !== only) continue;
      try {
        const load = (link: BankLink) => this.load(link, since, at);
        let result: Awaited<ReturnType<typeof load>>;
        try {
          if (known.validUntil <= at) throw new BankError('Die Zustimmung ist abgelaufen.', { code: 'EXPIRED_SESSION' });
          result = await load(known);
        } catch (e) {
          if (!(e instanceof BankError) || !e.code || !['EXPIRED_SESSION', 'CLOSED_SESSION', 'REVOKED_SESSION'].includes(e.code)) throw e;
          const renewed = await this.consent(known.id, known.name, known.country, known.business, session);
          await this.save(this.links.map((l) => (l.id === known.id ? renewed : l)));
          result = await load(renewed);
        }
        accounts.push(...result.accounts);
        transactions.push(...result.transactions);
        problems.push(...result.problems);
      } catch (e) {
        problems.push(`${label(known)}: ${e instanceof Error ? e.message : 'Der Abruf ist fehlgeschlagen.'}`);
      }
    }
    return { snapshot: { at, accounts, transactions, holdings: [] }, problems };
  }

  private async load(link: BankLink, since: (accountId: string) => string | undefined, at: string) {
    const accounts: Account[] = [];
    const transactions: Tx[] = [];
    const problems: string[] = [];
    for (const a of link.accounts) {
      const { balances } = await this.call<{ balances: ApiBalance[] }>('GET', `accounts/${a.uid}/balances`);
      const balance = BALANCES.map((type) => balances.find((b) => b.balance_type === type)).find((b) => b) ?? balances[0];
      const account = toAccount(a, link, balance?.balance_amount, at);
      if (!balance) problems.push(`${label(link)}: Für „${account.name}“ liefert die Bank keinen Saldo.`);
      const booked = (await this.transactions(a.uid, since(account.id))).filter((t) => t.status === undefined || t.status === 'BOOK');
      const dated = booked.filter(bookingDay);
      if (dated.length < booked.length) problems.push(`${label(link)}: ${booked.length - dated.length} Umsätze ohne Datum wurden ausgelassen.`);
      accounts.push(account);
      transactions.push(...toTxs(dated, account.id));
    }
    return { accounts, transactions, problems };
  }

  private async transactions(uid: string, since?: string): Promise<ApiTx[]> {
    const from = since && addDays(since.slice(0, 10), -OVERLAP_DAYS);
    // „longest“ holt so viel, wie die Bank hergibt, statt bei einem zu frühen Anfang abzulehnen.
    const read = (longest: boolean) => this.pages(uid, { ...(from ? { date_from: from } : {}), ...(longest ? { strategy: 'longest' } : {}) });
    if (!from) return read(true);
    try {
      return await read(false);
    } catch (e) {
      if (e instanceof BankError && e.code === 'WRONG_TRANSACTIONS_PERIOD') return read(true);
      throw e;
    }
  }

  private async pages(uid: string, query: Record<string, string>): Promise<ApiTx[]> {
    const out: ApiTx[] = [];
    // Auch eine leere Seite kann eine Fortsetzung haben.
    for (let key: string | undefined; ;) {
      const page: { transactions: ApiTx[]; continuation_key?: string | null } =
        await this.call('GET', `accounts/${uid}/transactions?${new URLSearchParams({ ...query, ...(key ? { continuation_key: key } : {}) })}`);
      out.push(...page.transactions);
      if (!page.continuation_key) return out;
      if (page.continuation_key === key) throw new BankError('Die Bank liefert immer wieder dieselbe Seite.');
      key = page.continuation_key;
    }
  }

  async disconnect(connectionId: string): Promise<void> {
    const link = this.links.find((l) => l.id === connectionId);
    if (!link) return;
    try {
      await this.call('DELETE', `sessions/${link.sessionId}`);
    } catch (e) {
      // Eine Zustimmung, die es nicht mehr gibt, muss niemand widerrufen.
      if (!(e instanceof BankError) || !e.code || !/SESSION/.test(e.code)) throw e;
    }
    await this.save(this.links.filter((l) => l !== link));
  }

  async submit(payment: Payment, iban: string, connectionId: string, session: BankSession, started: (remoteId: string) => Promise<void>): Promise<PaymentOutcome> {
    const link = this.links.find((l) => l.id === connectionId);
    if (!link) throw new BankError('Die Verbindung zu dieser Bank gibt es nicht mehr.');
    const type = payment.instant ? 'INST_SEPA' : 'SEPA';
    const { payments = [] } = await this.aspsp(link.name, link.country);
    if (!payments.some((p) => p.payment_type === type)) throw new BankError(`${link.name} nimmt über Enable Banking keine ${payment.instant ? 'Echtzeitüberweisungen' : 'Überweisungen'} an.`);
    const state = randomUUID();
    const created = await this.call<{ payment_id: string; url: string }>('POST', 'payments', {
      payment_type: type, payment_request: paymentRequest(payment, iban), aspsp: { name: link.name, country: link.country },
      state, redirect_url: this.config.redirectUrl, psu_type: link.business ? 'business' : 'personal',
    });
    // Erst sichern, dann öffnen: Stürzt die App ab, lässt sich das Ergebnis später noch abfragen.
    await started(created.payment_id);
    let reason = '';
    try {
      await this.visit(created.url, state, session);
    } catch (e) {
      reason = `${(e as Error).message} `;
    }
    // Was wirklich gilt, weiß nur die Bank, auch nach einem Abbruch auf der Seite.
    try {
      const result = await this.paymentStatus(created.payment_id);
      return result.state === 'unklar' ? { ...result, message: `${reason}${result.message}` } : result;
    } catch (e) {
      return { state: 'unklar', message: `${reason}${(e as Error).message} Prüfe den Status, bevor du erneut sendest.` };
    }
  }

  async paymentStatus(remoteId: string): Promise<PaymentOutcome> {
    const { status, status_reason_information: why } = await this.call<{ status: string; status_reason_information?: { status_reason_description?: string } | null }>('GET', `payments/${encodeURIComponent(remoteId)}`);
    switch (status) {
      case 'RJCT': return { state: 'fehler', message: why?.status_reason_description || 'Die Bank hat den Auftrag abgelehnt.' };
      case 'CANC': return { state: 'fehler', message: 'Der Auftrag wurde abgebrochen.' };
      case 'ACSC': case 'ACCC': return { state: 'fertig', pending: false };
      case 'ACCP': case 'ACSP': case 'ACTC': case 'ACWC': case 'ACWP': return { state: 'fertig', pending: true };
      default: return { state: 'unklar', message: 'Der Auftrag ist bei der Bank noch nicht freigegeben.' };
    }
  }
}

/** Übersetzt eine Überweisung in die Anfrage an Enable Banking. */
export function paymentRequest(p: Payment, iban: string): unknown {
  const [order, ...more] = p.orders;
  if (p.kind !== 'ueberweisung' || !order || more.length) throw new BankError('Über diesen Bankzugang gehen nur einzelne Überweisungen.');
  const account = (value: string) => ({ scheme_name: 'IBAN', identification: normalizeIban(value) });
  return {
    credit_transfer_transaction: [{
      instructed_amount: { currency: 'EUR', amount: `${Math.floor(order.amount / 100)}.${String(order.amount % 100).padStart(2, '0')}` },
      beneficiary: { creditor: { name: order.name }, creditor_account: account(order.iban) },
      ...(order.purpose ? { remittance_information: [order.purpose] } : {}),
      ...(p.date ? { requested_execution_date: p.date } : {}),
    }],
    debtor_account: account(iban),
  };
}

const accountId = (a: ApiAccount): string => `eb-${a.identification_hash ?? a.uid}`;
const label = (l: Pick<BankLink, 'name' | 'business'>): string => (l.business ? `${l.name} geschäftlich` : l.name);
const bookingDay = (t: ApiTx): string | undefined => t.booking_date ?? t.transaction_date ?? t.value_date ?? undefined;

function toAccount(a: ApiAccount, link: BankLink, balance: Money | undefined, at: string): Account {
  const iban = a.account_id?.iban;
  const currency = a.currency ?? balance?.currency ?? 'EUR';
  const name = a.details || a.product || (iban ? `Konto ${iban.slice(-4)}` : 'Konto');
  return {
    id: accountId(a),
    name: currency === 'EUR' || name.includes(currency) ? name : `${name} ${currency}`,
    bankName: link.name,
    type: TYPES[a.cash_account_type ?? ''] ?? 'sonstige',
    currency,
    iban,
    holder: a.name ?? undefined,
    group: label(link),
    inTotal: true,
    balance: toCents(Number(balance?.amount ?? 0)),
    overdraft: a.credit_limit ? toCents(Number(a.credit_limit.amount)) : undefined,
    updatedAt: at,
    source: { kind: 'bank', provider: 'enablebanking', connectionId: link.id },
  };
}

/**
 * Banken liefern keine verlässliche Kennung: Sie kann fehlen oder doppelt vorkommen. Deshalb entsteht sie aus dem Inhalt,
 * und gleiche Umsätze eines Tages werden gezählt. Ein Abruf enthält immer ganze Tage, also bleibt die Zählung gleich.
 */
function toTxs(list: ApiTx[], account: string): Tx[] {
  const seen = new Map<string, number>();
  return list.map((t) => {
    const out = t.credit_debit_indicator === 'DBIT';
    const date = bookingDay(t)!.slice(0, 10);
    const { currency, amount } = t.transaction_amount;
    const name = (out ? t.creditor : t.debtor)?.name ?? '';
    const purpose = (t.remittance_information ?? []).join(' ').trim();
    const cents = Math.abs(toCents(Number(amount))) * (out ? -1 : 1);
    const content = JSON.stringify([account, date, cents, currency, ...(t.entry_reference ? [t.entry_reference] : [name, purpose])]);
    const count = seen.get(content) ?? 0;
    seen.set(content, count + 1);
    return {
      id: `eb-${createHash('sha256').update(`${content}#${count}`).digest('hex').slice(0, 32)}`,
      accountId: account,
      date,
      valueDate: (t.value_date ?? date).slice(0, 10),
      amount: cents,
      currency,
      name,
      purpose,
      iban: (out ? t.creditor_account : t.debtor_account)?.iban,
      bic: (out ? t.creditor_agent : t.debtor_agent)?.bic_fi,
      bookingText: t.bank_transaction_code?.description ?? undefined,
      done: false,
    };
  });
}

async function failure(res: Response): Promise<BankError> {
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  // Der Fehlercode ist das Feld in Großbuchstaben, zum Beispiel EXPIRED_SESSION.
  const code = Object.values(json).find((v): v is string => typeof v === 'string' && /^[A-Z][A-Z_]{4,}$/.test(v));
  if (res.status === 429) return new BankError('Die Bank erlaubt gerade keine weiteren Abrufe. Versuche es in etwa sechs Stunden wieder.', { code });
  if (res.status === 401 && !code?.includes('SESSION')) return new BankError('Enable Banking hat die Anmeldung abgelehnt. Prüfe Anwendungs-ID und Schlüsseldatei in den Einstellungen.', { code });
  const detail = typeof json.message === 'string' ? json.message : code;
  return new BankError(`Enable Banking meldet einen Fehler (${res.status})${detail ? `: ${detail}` : '.'}`, { code });
}
