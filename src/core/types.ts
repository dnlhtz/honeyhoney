/** Alle Beträge sind ganze Cent, alle Tage sind Text im Format JJJJ-MM-TT. */

export type AccountType = 'giro' | 'spar' | 'kreditkarte' | 'depot' | 'darlehen' | 'bar' | 'sonstige';

export type AccountSource =
  | { kind: 'bank'; provider: 'enablebanking' | 'fints'; connectionId: string }
  | { kind: 'manuell' }
  | { kind: 'demo' };

export interface Account {
  id: string;
  name: string;
  bankName: string;
  type: AccountType;
  currency: string;
  iban?: string;
  holder?: string;
  group: string;
  inTotal: boolean;
  /** Bankkonten: Saldo laut Bank. Manuelle Konten: Anfangssaldo, zu dem die Umsätze addiert werden. */
  balance: number;
  overdraft?: number;
  updatedAt?: string;
  source: AccountSource;
}

export interface Split {
  id: string;
  amount: number;
  categoryId?: string;
  note?: string;
}

export interface Tx {
  id: string;
  accountId: string;
  date: string;
  valueDate: string;
  amount: number;
  currency: string;
  name: string;
  purpose: string;
  iban?: string;
  bic?: string;
  bookingText?: string;
  endToEndId?: string;
  mandateId?: string;
  creditorId?: string;
  categoryId?: string;
  /** Von Hand gesetzte Kategorien werden von Regeln nie überschrieben. */
  categoryBy?: 'regel' | 'hand';
  note?: string;
  done: boolean;
  splits?: Split[];
}

export interface Category {
  id: string;
  name: string;
  parentId?: string;
  /** Platz in der Farbpalette, 0 bis 7. */
  color: number;
  inReports: boolean;
}

export type RuleField = 'name' | 'zweck' | 'iban' | 'buchungstext' | 'glaeubiger' | 'betrag' | 'alles';
export type RuleOp = 'enthaelt' | 'ist' | 'muster' | 'regex' | 'groesser' | 'kleiner';

export interface Condition {
  field: RuleField;
  op: RuleOp;
  value: string;
}

export interface Rule {
  id: string;
  categoryId: string;
  mode: 'alle' | 'eine';
  conditions: Condition[];
}

export type BudgetPeriod = 'monat' | 'quartal' | 'jahr';

export interface Budget {
  id: string;
  categoryId: string;
  amount: number;
  period: BudgetPeriod;
}

export type PaymentKind = 'ueberweisung' | 'dauerauftrag' | 'lastschrift';
export type Frequency = 'MONTHLY' | 'EVERY_TWO_MONTHS' | 'QUARTERLY' | 'SEMI_ANNUAL' | 'ANNUAL';

export interface Order {
  name: string;
  iban: string;
  amount: number;
  purpose: string;
  endToEndId?: string;
  mandateId?: string;
  mandateDate?: string;
}

export interface PaymentFields {
  kind: PaymentKind;
  accountId: string;
  orders: Order[];
  instant: boolean;
  /** Ausführungstag; bei Daueraufträgen der erste Tag. */
  date?: string;
  endDate?: string;
  frequency?: Frequency;
  creditorId?: string;
  debitType?: 'BASIC' | 'B2B';
  sequence?: 'OOFF' | 'FRST' | 'RCUR' | 'FNAL';
}

/**
 * entwurf: liegt im Ausgang. freigabe: Freigabeseite ist offen. gesendet: von der Bank angenommen.
 * fehler: abgelehnt. unklar: Ergebnis unbekannt, darf nicht ungeprüft erneut gesendet werden.
 */
export type PaymentStatus = 'entwurf' | 'freigabe' | 'gesendet' | 'fehler' | 'unklar';

export interface Payment extends PaymentFields {
  id: string;
  createdAt: string;
  status: PaymentStatus;
  message?: string;
  /** Kennung des Auftrags beim Bankzugang. */
  remoteId?: string;
  /** Angenommen, aber noch nicht endgültig ausgeführt. */
  pending?: boolean;
}

export interface Template extends PaymentFields {
  id: string;
  title: string;
}

export interface Holding {
  id: string;
  accountId: string;
  name: string;
  isin?: string;
  wkn?: string;
  quantity: number;
  quote?: number;
  quoteCurrency?: string;
  quoteDate?: string;
  entryQuote?: number;
  value: number;
  profit?: number;
}

export type AssetKind = 'etf' | 'aktie' | 'fonds' | 'anleihe' | 'krypto' | 'rohstoff' | 'sonstige';
export type TradeKind = 'kauf' | 'verkauf' | 'dividende' | 'zinsen' | 'einlieferung' | 'auslieferung';

/** Eine Buchung in einem Depot. Alles in Euro. */
export interface Trade {
  id: string;
  accountId: string;
  date: string;
  kind: TradeKind;
  name: string;
  isin?: string;
  asset: AssetKind;
  /** Stück und Kurs je Stück; bei Dividenden und Zinsen beide 0. */
  quantity: number;
  price: number;
  /** Stück mal Kurs, bei Dividenden und Zinsen der Bruttoertrag. In Cent, ohne Gebühren und Steuern. */
  amount: number;
  fees: number;
  taxes: number;
}

/** Von Hand eingetragener Kurs. `key` ist die ISIN oder, ohne ISIN, der Name in Kleinbuchstaben. */
export interface Quote {
  key: string;
  date: string;
  price: number;
}

/** Unter welchem Kürzel ein Wertpapier bei der Kursquelle läuft. */
export interface SecuritySymbol {
  key: string;
  symbol: string;
  /** Bis zu diesem Tag sind Kurse abgerufen. */
  through?: string;
  /** Vom Nutzer eingetragen statt über die ISIN gefunden. */
  manual?: boolean;
}

export interface Statement {
  id: string;
  accountId: string;
  name: string;
  date: string;
  size: number;
}

/** Ein Beleg an einem Umsatz. Die Datei liegt im Belegordner unter „_zugeordnet“. */
export interface Receipt {
  id: string;
  txId: string;
  /** Name der Datei unter „_zugeordnet“. */
  file: string;
  addedAt: string;
  /** Wer zugeordnet hat. */
  by: 'hand' | 'ki' | 'assistent';
}

/** Basiszinssatz nach § 247 BGB in Prozent, gültig ab einem Tag. */
export interface BaseRate {
  from: string;
  rate: number;
}

/** Eine Rückzahlung. Mit `txId` gehört sie zu einem eingegangenen Umsatz, ohne kam sie bar. */
export interface LoanRepayment {
  id: string;
  date: string;
  amount: number;
  txId?: string;
  note?: string;
}

/** Geld, das der Nutzer einer Person geliehen hat. */
export interface Loan {
  id: string;
  person: string;
  amount: number;
  date: string;
  /** Prozent im Jahr. Fehlt die Angabe, ist das Darlehen zinslos. */
  interestRate?: number;
  /** `interestRate` sind Prozentpunkte über dem Basiszinssatz nach § 247 BGB. Der Zins ändert sich dann mit ihm. */
  interestBase?: boolean;
  dueDate?: string;
  note?: string;
  repayments: LoanRepayment[];
}

export interface Settings {
  autoLockMinutes: number;
  syncOnOpen: boolean;
  /** Kurse beim Öffnen der Wertpapiere abrufen. Fehlt die Angabe, gilt ja. */
  fetchQuotes?: boolean;
  /** Assistenten dürfen über MCP lesen und sortieren. */
  mcp?: boolean;
  /** Der Ordner auf diesem Rechner, in dem Belege liegen. Neue direkt darin, zugeordnete im Unterordner „_zugeordnet“. */
  receiptFolder?: string;
  /** Wer Belege liest. Der Schlüssel liegt bei den Geheimnissen, nicht hier. */
  ai?: { kind: 'anthropic' | 'lokal'; model: string; url?: string };
}

export interface Data {
  version: 1;
  accounts: Account[];
  transactions: Tx[];
  categories: Category[];
  rules: Rule[];
  budgets: Budget[];
  payments: Payment[];
  templates: Template[];
  holdings: Holding[];
  trades: Trade[];
  quotes: Quote[];
  symbols: SecuritySymbol[];
  /** Letzter Kursabruf. */
  quotesAt?: string;
  statements: Statement[];
  /** Entscheidungen des Nutzers, ob eine regelmäßige Abbuchung ein Abo ist, je Kennung aus der Erkennung. */
  subscriptionMarks: Record<string, 'abo' | 'kein'>;
  loans: Loan[];
  receipts: Receipt[];
  /** Vom Nutzer nachgetragene Basiszinssätze. Sie ergänzen die mitgelieferte Liste. */
  baseRates: BaseRate[];
  settings: Settings;
  lastSync?: string;
}
