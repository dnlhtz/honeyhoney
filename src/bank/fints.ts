import { createHash, randomUUID } from 'node:crypto';
import { AccountType as Kind, FinTSClient, FinTSConfig, SepaValidationError, type BankAccount, type BankingInformation, type ClientResponse, type TransferResponse } from 'lib-fints';
import type { Account, AccountType, Holding, Payment, Tx } from '../core/types.ts';
import type { BankSnapshot } from '../core/store.ts';
import { normalizeIban, toCents } from '../core/format.ts';
import { addDays } from '../core/dates.ts';
import { BankError, type BankSession, type PaymentOutcome } from './provider.ts';

/** Eine Bank, direkt über FinTS mit PIN und TAN verbunden. */
export interface FintsConnection {
  id: string;
  bankName: string;
  blz: string;
  url: string;
  userId: string;
  /** Fehlt die PIN, fragt die App bei jedem Abruf danach. */
  pin?: string;
  tanMethodId?: number;
  tanMedia?: string;
  /** Was die Bank über sich und die Konten mitgeteilt hat. Die Bank erwartet, dass es erhalten bleibt. */
  info: BankingInformation;
}

export interface FintsConfig {
  /** Die Registrierungsnummer der Deutschen Kreditwirtschaft für diese App. */
  productId: string;
  connections: FintsConnection[];
}

export interface FintsLogin {
  bankName: string;
  blz: string;
  url: string;
  userId: string;
  pin: string;
  savePin: boolean;
}

export type FintsClient = { config: Pick<FinTSConfig, 'availableTanMethods' | 'selectedTanMethod' | 'bankingInformation'> } & Pick<FinTSClient,
  'synchronize' | 'synchronizeWithTan' | 'selectTanMethod' | 'selectTanMedia' | 'canGetTanMedia' | 'getTanMedia'
  | 'canGetAccountBalance' | 'getAccountBalance' | 'getAccountBalanceWithTan' | 'canGetAccountStatements' | 'getAccountStatements' | 'getAccountStatementsWithTan'
  | 'canGetPortfolio' | 'getPortfolio' | 'getPortfolioWithTan' | 'canGetCreditCardStatements' | 'getCreditCardStatements' | 'getCreditCardStatementsWithTan'
  | 'canTransfer' | 'transfer' | 'confirmTransfer' | 'transferWithTan' | 'cancelTransfer'>;

interface Options {
  /** Muss die Verbindungen dauerhaft sichern. */
  save(connections: FintsConnection[]): Promise<void>;
  version: string;
  /** Nur für Tests: ersetzt die Verbindung zur Bank. */
  client?: (config: FinTSConfig) => FintsClient;
}

const TYPES: Partial<Record<Kind, AccountType>> = {
  [Kind.CheckingAccount]: 'giro', [Kind.SavingsAccount]: 'spar', [Kind.FixedDepositAccount]: 'spar', [Kind.SecuritiesAccount]: 'depot',
  [Kind.InvestmentCompanyFund]: 'depot', [Kind.LoanMortgageAccount]: 'darlehen', [Kind.CreditCardAccount]: 'kreditkarte',
};
/** Banken buchen manches rückwirkend. So viele Tage werden bei jedem Abruf erneut gelesen. */
const OVERLAP_DAYS = 10;
/** Beim ersten Abruf. Für ältere Umsätze verlangen Banken meist eine TAN, manche lehnen ab. */
const FIRST_DAYS = 365;
const MEDIA_REQUIRED = 2;
/** So oft fragt die App bei einer Überweisung nach Freigabe oder TAN, bevor sie aufgibt. */
const TRANSFER_ROUNDS = 12;

const hash = (...parts: unknown[]): string => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
const day = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const clean = (text?: string): string => (text ?? '').replace(/\s+/g, ' ').trim();

/** Anmeldung abgelehnt oder Zugang gesperrt. Danach darf die PIN nicht noch einmal gesendet werden, sonst sperrt die Bank. */
const refused = (r: ClientResponse): boolean => r.bankAnswers.some((a) => a.code === 9340 || (a.code >= 9900 && a.code <= 9999));

function explain(r: ClientResponse): string {
  const errors = r.bankAnswers.filter((a) => a.code >= 9000).map((a) => `${clean(a.text)} (${a.code})`);
  if (errors.length) return `Die Bank meldet: ${[...new Set(errors)].join(' ')}`;
  return r.error ? `Die Bank ist nicht erreichbar oder antwortet unverständlich: ${r.error.message}` : 'Die Bank hat die Anfrage ohne Begründung abgelehnt.';
}

class Stop extends BankError {}

export class Fints {
  private connections: FintsConnection[];

  constructor(private config: FintsConfig, private options: Options) {
    this.connections = config.connections;
  }

  private client(config: FinTSConfig): FintsClient {
    return this.options.client ? this.options.client(config) : new FinTSClient(config);
  }

  private async save(connections: FintsConnection[]): Promise<void> {
    await this.options.save(connections);
    this.connections = connections;
  }

  /** Führt eine Anfrage zu Ende, auch wenn die Bank dazwischen eine TAN oder eine Freigabe verlangt. */
  private async finish<R extends ClientResponse>(client: FintsClient, bank: string, session: BankSession, first: Promise<R>, next: (reference: string, tan?: string) => Promise<R>): Promise<R> {
    let r = await first;
    for (let round = 0; r.success && r.requiresTan; round++) {
      if (session.signal.aborted) throw new Stop('Du hast den Vorgang beendet.');
      if (round >= 10 || !r.tanReference) throw new Stop(`${bank}: Die Freigabe ist nicht angekommen. Versuche es noch einmal.`);
      const method = client.config.selectedTanMethod;
      const text = clean(r.tanChallenge) || undefined;
      if (method?.isDecoupled) {
        await session.ask({ kind: 'freigabe', title: `${bank}: Freigabe in der App`, text: round ? 'Die Bank hat noch keine Freigabe gesehen. Gib den Vorgang in der App deiner Bank frei und bestätige dann erneut.' : text ?? 'Gib den Vorgang in der App deiner Bank frei.' });
        r = await next(r.tanReference);
      } else {
        const image = r.tanPhoto && `data:${r.tanPhoto.mimeType};base64,${Buffer.from(r.tanPhoto.image).toString('base64')}`;
        const tan = (await session.ask({ kind: 'tan', title: `${bank}: TAN eingeben`, text: text ?? (method ? `Verfahren: ${method.name}` : undefined), image })).trim();
        if (!tan) throw new Stop('Ohne TAN geht es nicht weiter.');
        r = await next(r.tanReference, tan);
      }
    }
    if (!r.success) throw refused(r) || r.error ? new Stop(explain(r)) : new BankError(explain(r));
    return r;
  }

  async connect(login: FintsLogin, session: BankSession): Promise<string> {
    const url = login.url.trim();
    if (!URL.canParse(url) || new URL(url).protocol !== 'https:') throw new BankError('Die Adresse der Bank muss mit https:// beginnen.');
    const blz = login.blz.replace(/\s/g, '');
    if (!/^\d{8}$/.test(blz)) throw new BankError('Die Bankleitzahl hat acht Ziffern.');
    if (!login.userId.trim() || !login.pin) throw new BankError('Anmeldename und PIN fehlen.');
    const bank = login.bankName.trim() || `Bank ${blz}`;
    const config = FinTSConfig.forFirstTimeUse(this.config.productId, this.options.version, url, blz, login.userId.trim(), login.pin);
    const client = this.client(config);
    // Erst der zweite Abgleich mit gewähltem TAN-Verfahren liefert die Konten.
    await this.finish(client, bank, session, client.synchronize(), (ref, tan) => client.synchronizeWithTan(ref, tan));
    const methods = client.config.availableTanMethods;
    if (!methods.length) throw new BankError(`${bank} bietet für diesen Zugang kein TAN-Verfahren an, das HoneyHoney kennt.`);
    const methodId = methods.length === 1 ? methods[0]!.id : Number(await session.ask({
      kind: 'wahl', title: `${bank}: TAN-Verfahren wählen`, text: 'Wähle das Verfahren, das du bei deiner Bank eingerichtet hast.',
      options: methods.map((m) => ({ value: String(m.id), label: m.name })),
    }));
    const method = client.selectTanMethod(methodId);
    let media: string | undefined;
    if (method.tanMediaRequirement === MEDIA_REQUIRED) {
      let names = method.activeTanMedia ?? [];
      if (!names.length && client.canGetTanMedia()) names = (await this.finish(client, bank, session, client.getTanMedia(), () => Promise.reject(new Stop('Die Bank verlangt hier unerwartet eine TAN.')))).tanMediaList;
      if (!names.length) throw new BankError(`${bank} nennt kein Gerät für das Verfahren „${method.name}“. Richte es zuerst bei der Bank ein.`);
      media = names.length === 1 ? names[0]! : await session.ask({ kind: 'wahl', title: `${bank}: Gerät wählen`, text: 'Auf welchem Gerät gibst du frei?', options: names.map((n) => ({ value: n, label: n })) });
      client.selectTanMedia(media);
    }
    await this.finish(client, bank, session, client.synchronize(), (ref, tan) => client.synchronizeWithTan(ref, tan));
    const info = client.config.bankingInformation;
    if (!info.upd?.bankAccounts.length) throw new BankError(`${bank} hat kein Konto gemeldet.`);
    const same = (c: FintsConnection) => c.blz === blz && c.userId === login.userId.trim();
    const connection: FintsConnection = {
      id: this.connections.find(same)?.id ?? randomUUID(), bankName: bank, blz, url, userId: login.userId.trim(), pin: login.savePin ? login.pin : undefined,
      tanMethodId: methodId, tanMedia: media, info,
    };
    await this.save([...this.connections.filter((c) => !same(c)), connection]);
    return connection.id;
  }

  async fetch(since: (accountId: string) => string | undefined, session: BankSession, only?: string): Promise<{ snapshot: BankSnapshot; problems: string[] }> {
    const snapshot: BankSnapshot = { at: new Date().toISOString(), accounts: [], transactions: [], holdings: [] };
    const problems: string[] = [];
    // Nacheinander, damit nie zwei Rückfragen gleichzeitig offen sind.
    for (const c of this.connections) {
      if (session.signal.aborted) break;
      if (only && c.id !== only) continue;
      try {
        await this.load(c, since, session, snapshot, problems);
      } catch (e) {
        problems.push(`${c.bankName}: ${e instanceof Error ? e.message : 'Der Abruf ist fehlgeschlagen.'}`);
      }
    }
    return { snapshot, problems };
  }

  /** Baut die Verbindung zu einer Bank auf. `keep` sichert, was die Bank dabei über sich mitgeteilt hat. */
  private async open(c: FintsConnection, session: BankSession): Promise<{ client: FintsClient; keep(): Promise<void> }> {
    const pin = c.pin ?? await session.ask({ kind: 'pin', title: `${c.bankName}: PIN eingeben`, text: `Die PIN für ${c.userId} ist nicht gespeichert.` });
    if (!pin) throw new BankError('Ohne PIN geht es nicht weiter.');
    const info = structuredClone(c.info);
    // Die PIN geht nur an die Adresse, die der Nutzer eingetragen hat, nie an eine aus der Antwort der Bank.
    if (info.bpd) info.bpd.url = c.url;
    const config = FinTSConfig.fromBankingInformation(this.config.productId, this.options.version, info, c.userId, pin, c.tanMethodId, c.tanMedia);
    const client = this.client(config);
    return {
      client,
      // Die Bank kann ihre Angaben bei jeder Anfrage erneuern.
      keep: async () => {
        const fresh = client.config.bankingInformation;
        if (JSON.stringify(fresh) !== JSON.stringify(c.info)) await this.save(this.connections.map((x) => (x.id === c.id ? { ...x, info: fresh } : x)));
      },
    };
  }

  private async load(c: FintsConnection, since: (accountId: string) => string | undefined, session: BankSession, snapshot: BankSnapshot, problems: string[]): Promise<void> {
    const { client, keep } = await this.open(c, session);
    const run = <R extends ClientResponse>(first: Promise<R>, next: (ref: string, tan?: string) => Promise<R>) => this.finish(client, c.bankName, session, first, next);
    const today = day(new Date());
    try {
      for (const a of client.config.bankingInformation.upd?.bankAccounts ?? []) {
        const id = `fints-${hash(c.blz, a.accountNumber, a.subAccountId ?? '', a.iban ?? '')}`;
        const depot = client.canGetPortfolio(a) && !client.canGetAccountStatements(a);
        const card = !depot && !client.canGetAccountStatements(a) && client.canGetCreditCardStatements(a);
        if (!depot && !card && !client.canGetAccountStatements(a) && !client.canGetAccountBalance(a)) continue;
        const account = toAccount(a, c, id, depot ? 'depot' : card ? 'kreditkarte' : undefined, snapshot.at);
        const known = since(id);
        const from = new Date(`${known ? addDays(known.slice(0, 10), -OVERLAP_DAYS) : addDays(today, -FIRST_DAYS)}T00:00:00`);
        try {
          if (depot) {
            const { portfolioStatement: p } = await run(client.getPortfolio(a), (ref, tan) => client.getPortfolioWithTan(ref, tan));
            const holdings = (p?.holdings ?? []).map((h, i): Holding => ({
              id: `${id}-${h.isin ?? h.wkn ?? i}`, accountId: id, name: clean(h.name) || h.isin || 'Wertpapier', isin: h.isin, wkn: h.wkn, quantity: h.amount ?? 0,
              quote: h.price, quoteCurrency: h.currency, quoteDate: h.date && day(h.date), entryQuote: h.acquisitionPrice, value: toCents(h.value ?? (h.amount ?? 0) * (h.price ?? 0)),
            }));
            account.balance = p?.totalValue !== undefined ? toCents(p.totalValue) : holdings.reduce((s, h) => s + h.value, 0);
            snapshot.holdings.push(...holdings);
          } else if (card) {
            const r = await run(client.getCreditCardStatements(a, from), (ref, tan) => client.getCreditCardStatementsWithTan(ref, tan)) as unknown as CardResponse;
            if (r.balance) account.balance = toCents(r.balance.balance);
            snapshot.transactions.push(...toTxs(r.statements.map((s) => ({ date: day(s.transactionDate), valueDate: day(s.valueDate), amount: s.amount, currency: s.currency, name: clean(s.remoteName), purpose: clean(s.purpose), reference: s.reference })), id));
          } else {
            if (client.canGetAccountBalance(a)) {
              const { balance } = await run(client.getAccountBalance(a), (ref, tan) => client.getAccountBalanceWithTan(ref, tan));
              if (balance) {
                account.balance = toCents(balance.balance);
                account.overdraft = balance.creditLimit ? toCents(balance.creditLimit) : undefined;
              }
            }
            if (client.canGetAccountStatements(a)) {
              const { statements } = await run(client.getAccountStatements(a, from), (ref, tan) => client.getAccountStatementsWithTan(ref, tan));
              snapshot.transactions.push(...toTxs(statements.flatMap((s) => s.transactions).map((t) => ({
                date: day(t.entryDate), valueDate: day(t.valueDate), amount: t.amount, currency: account.currency, name: clean(t.remoteName), purpose: clean(t.purpose) || clean(t.additionalInformation),
                iban: t.remoteAccountNumber, bic: t.remoteBankId, bookingText: clean(t.bookingText) || undefined, endToEndId: t.e2eReference, mandateId: t.mandateReference, creditorId: t.remoteIdentifier,
              })), id));
            }
          }
          snapshot.accounts.push(account);
        } catch (e) {
          if (e instanceof Stop || !(e instanceof BankError)) throw e;
          // Dieses eine Konto geht nicht, die anderen schon.
          problems.push(`${c.bankName}, ${account.name}: ${e.message}`);
        }
      }
    } finally {
      await keep();
    }
  }

  /**
   * Sendet eine einzelne SEPA-Überweisung. Die Bank prüft zuerst, ob der Name zur IBAN passt. Passt er nicht, entscheidet der Nutzer.
   * `started` sichert die Referenz, bevor der Auftrag zur Bank geht, damit er sich nach einem Absturz in den Umsätzen wiederfinden lässt.
   */
  async submit(payment: Payment, iban: string, connectionId: string, session: BankSession, started: (remoteId: string) => Promise<void>): Promise<PaymentOutcome> {
    const c = this.connections.find((x) => x.id === connectionId);
    if (!c) return { state: 'fehler', message: 'Die Verbindung zu dieser Bank gibt es nicht mehr. Verbinde sie neu.' };
    const order = payment.orders[0]!;
    let session_: { client: FintsClient; keep(): Promise<void> };
    try {
      session_ = await this.open(c, session);
    } catch (e) {
      return { state: 'fehler', message: e instanceof Error ? e.message : 'Die Überweisung ließ sich nicht vorbereiten.' };
    }
    const { client, keep } = session_;
    const own = () => client.config.bankingInformation.upd?.bankAccounts.find((a) => a.iban && normalizeIban(a.iban) === normalizeIban(iban));
    let r: TransferResponse;
    try {
      if (!own()) return { state: 'fehler', message: `${c.bankName} meldet dieses Konto nicht mehr.` };
      if (!client.canTransfer(own())) {
        // Bankangaben aus einer früheren Verbindung kennen die Regeln für Überweisungen noch nicht.
        await this.finish(client, c.bankName, session, client.synchronize(), (ref, tan) => client.synchronizeWithTan(ref, tan));
        await keep();
      }
      const account = own();
      if (!account || !client.canTransfer(account)) return { state: 'fehler', message: `${c.bankName} nimmt von diesem Konto über FinTS keine Überweisungen an, oder das gewählte TAN-Verfahren reicht dafür nicht.` };
      const endToEndId = order.endToEndId || randomUUID().replaceAll('-', '');
      await started(endToEndId);
      r = await client.transfer(account, { name: order.name, iban: order.iban, amount: order.amount / 100, purpose: order.purpose || undefined, endToEndId });
    } catch (e) {
      // Bis hierhin ist nichts zur Bank gegangen, was Geld bewegt.
      const message = e instanceof SepaValidationError ? `Die Bank nimmt diese Angabe so nicht an: ${FIELDS[e.field] ?? e.field}. Erlaubt sind nur die Zeichen des SEPA-Zeichensatzes, also keine Emojis und nur wenige Sonderzeichen.`
        : e instanceof Error ? e.message : 'Die Überweisung ließ sich nicht vorbereiten.';
      return { state: 'fehler', message };
    }
    try {
      for (let round = 0; r.success && (r.requiresVopConfirmation || r.requiresTan); round++) {
        const step = await this.nextStep(client, c.bankName, order.name, r, round, session).catch(() => undefined);
        if (!step) {
          const dropped = await client.cancelTransfer(r.transferId);
          if (!dropped) return { state: 'unklar', message: UNCLEAR };
          return dropped.retrySafe ? { state: 'fehler', message: 'Nicht gesendet. Die Überweisung wurde vor der Freigabe abgebrochen.' } : toOutcome(dropped);
        }
        r = await step();
      }
      return toOutcome(r);
    } catch (e) {
      // Der Auftrag liegt womöglich schon bei der Bank.
      return { state: 'unklar', message: `${UNCLEAR} ${e instanceof Error ? e.message : ''}`.trim() };
    } finally {
      await keep().catch(() => undefined);
    }
  }

  /** Fragt den Nutzer, was die Bank gerade braucht. Ohne Ergebnis wird die Überweisung abgebrochen. */
  private async nextStep(client: FintsClient, bank: string, payee: string, r: TransferResponse, round: number, session: BankSession): Promise<(() => Promise<TransferResponse>) | undefined> {
    if (session.signal.aborted || round >= TRANSFER_ROUNDS) return undefined;
    if (r.requiresVopConfirmation) {
      // Eine Übereinstimmung braucht keine Entscheidung. Alles andere entscheidet der Nutzer.
      if (r.vop?.result !== 'match') {
        const answer = await session.ask({ kind: 'entscheidung', title: `${bank}: Empfänger prüfen`, text: payeeWarning(payee, r.vop), options: [{ value: 'senden', label: 'Trotzdem senden' }, { value: 'nein', label: 'Nicht senden' }] });
        if (answer !== 'senden') return undefined;
      }
      return () => client.confirmTransfer(r.transferId);
    }
    const reference = r.tanReference;
    if (!reference) return undefined;
    const method = client.config.selectedTanMethod;
    const text = clean(r.tanChallenge) || undefined;
    if (method?.isDecoupled) {
      await session.ask({ kind: 'freigabe', title: `${bank}: Überweisung freigeben`, text: round && !text ? 'Die Bank hat noch keine Freigabe gesehen. Gib die Überweisung in der App deiner Bank frei und bestätige dann erneut.' : text ?? 'Gib die Überweisung in der App deiner Bank frei.' });
      return () => client.transferWithTan(reference);
    }
    const image = r.tanPhoto && `data:${r.tanPhoto.mimeType};base64,${Buffer.from(r.tanPhoto.image).toString('base64')}`;
    const tan = (await session.ask({ kind: 'tan', title: `${bank}: TAN für die Überweisung`, text: text ?? (method ? `Verfahren: ${method.name}` : undefined), image })).trim();
    return tan ? () => client.transferWithTan(reference, tan) : undefined;
  }

  async disconnect(connectionId: string): Promise<void> {
    await this.save(this.connections.filter((c) => c.id !== connectionId));
  }
}

const UNCLEAR = 'Die Bank hat die Überweisung womöglich ausgeführt. Prüfe die Umsätze des Kontos, bevor du sie noch einmal sendest.';
const FIELDS: Record<string, string> = { name: 'Name des Empfängers', iban: 'IBAN', bic: 'BIC', amount: 'Betrag', purpose: 'Verwendungszweck', endToEndId: 'Referenz', debtorName: 'Name des Kontoinhabers' };

function toOutcome(r: TransferResponse): PaymentOutcome {
  if (r.success) return { state: 'fertig', pending: false };
  const errors = [...new Set(r.bankAnswers.filter((a) => a.code >= 9000).map((a) => `${clean(a.text)} (${a.code})`))];
  const why = errors.length ? `Die Bank meldet: ${errors.join(' ')}` : `Grund laut Protokoll: ${r.failureReason}`;
  return r.outcomeUncertain ? { state: 'unklar', message: `${UNCLEAR} ${why}` } : { state: 'fehler', message: why };
}

type Vop = NonNullable<TransferResponse['vop']>;

/** Was der Nutzer sehen muss, bevor er trotz abweichendem Namen sendet. Die Hinweise der Bank gehören vollständig dazu. */
export function payeeWarning(payee: string, vop?: Vop): string {
  const plain = (text: string) => text.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').split('\n').map(clean).filter(Boolean);
  const lines =
    vop?.result === 'closeMatch' ? [`Der Name „${payee}“ passt nicht genau zu dieser IBAN.${vop.suggestedName ? ` Bei der Bank des Empfängers lautet das Konto auf „${clean(vop.suggestedName)}“.` : ''}`]
    : vop?.result === 'noMatch' ? [`Der Name „${payee}“ passt nicht zu dem Konto mit dieser IBAN.`]
    : [`Die Bank konnte nicht prüfen, ob der Name „${payee}“ zu dieser IBAN gehört.${vop?.notApplicableReason ? ` ${clean(vop.notApplicableReason)}` : ''}`];
  for (const line of vop?.paymentStatusReport?.groupReasons ?? []) lines.push(...plain(line.replace(/^[A-Z]{4} /, '')));
  if (vop?.notice) lines.push(...plain(vop.notice));
  lines.push('Sendest du trotzdem, kann das Geld bei jemand anderem ankommen. Deine Bank haftet dann nicht dafür.');
  return [...new Set(lines)].join('\n');
}

interface CardResponse { balance?: { balance: number }; statements: { transactionDate: Date; valueDate: Date; amount: number; currency: string; purpose: string; remoteName?: string; reference?: string }[] }

function toAccount(a: BankAccount, c: FintsConnection, id: string, type: AccountType | undefined, at: string): Account {
  const number = a.iban ?? a.accountNumber;
  return {
    id, name: clean(a.product) || `Konto ${number.slice(-4)}`, bankName: c.bankName, type: type ?? TYPES[a.accountType] ?? 'sonstige', currency: a.currency || 'EUR',
    iban: a.iban, holder: clean(a.holder1) || undefined, group: c.bankName, inTotal: true, balance: 0, updatedAt: at, source: { kind: 'bank', provider: 'fints', connectionId: c.id },
  };
}

type Raw = Pick<Tx, 'date' | 'valueDate' | 'currency' | 'name' | 'purpose' | 'iban' | 'bic' | 'bookingText' | 'endToEndId' | 'mandateId' | 'creditorId'> & { amount: number; reference?: string };

/** Die Kennung entsteht aus dem Inhalt, gleiche Umsätze eines Tages werden gezählt. Ein Abruf enthält immer ganze Tage, also bleibt die Zählung gleich. */
function toTxs(list: Raw[], account: string): Tx[] {
  const seen = new Map<string, number>();
  return list.map(({ reference, amount, ...t }) => {
    const cents = toCents(amount);
    const content = hash(account, t.date, cents, t.currency, t.name, t.purpose, reference ?? '');
    const count = seen.get(content) ?? 0;
    seen.set(content, count + 1);
    return { ...t, id: `ft-${hash(content, count)}`, accountId: account, amount: cents, endToEndId: t.endToEndId === 'NOTPROVIDED' ? undefined : t.endToEndId, done: false };
  });
}
