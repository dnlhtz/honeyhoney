import type { Data } from '../core/types.ts';
import type { Action } from '../core/store.ts';
import type { Bank, BankQuestion } from '../bank/provider.ts';
import type { FintsLogin } from '../bank/fints.ts';
import type { InboxFile } from './receipts.ts';
import type { ReceiptFacts } from '../core/receipts.ts';

/** Woher ein Beleg kommt: aus dem Belegordner, von einem Pfad auf dem Rechner oder als Inhalt, wenn die Quelle keinen Pfad hat. */
/** Was die KI mit einem neuen Beleg gemacht hat. */
export interface MatchResult {
  file: string;
  facts?: ReceiptFacts;
  /** Der Umsatz, an dem der Beleg jetzt hängt. */
  txId?: string;
  why: string;
}

export type ReceiptSource = { inbox: string } | { path: string } | { name: string; bytes: Uint8Array };

export interface Status {
  vault: 'fehlt' | 'gesperrt' | 'offen';
  access?: { applicationId: string; redirectUrl: string };
  /** Die Registrierungsnummer für den direkten Bankzugang. */
  fints?: { productId: string };
  /** Ob ein KI-Schlüssel hinterlegt ist. Der Schlüssel selbst verlässt den Hauptprozess nicht. */
  aiKey?: boolean;
}

/** Der Zugang für Assistenten über MCP. */
export interface McpInfo {
  running: boolean;
  url: string;
  token?: string;
  /** Warum der Server nicht läuft, obwohl er eingeschaltet ist. */
  problem?: string;
}

export interface BankState {
  busy?: 'verbinden' | 'abrufen' | 'senden';
  /** Die Bankseite ist im Browser offen und wartet auf den Nutzer. */
  waiting: boolean;
  /** Die Bank braucht eine Antwort vom Nutzer. */
  question?: BankQuestion;
  problems: string[];
}

/** Was die Oberfläche vom Hauptprozess verlangen kann. Kein Zugriff auf Dateien, Netz oder Geheimnisse. */
export interface Api {
  status(): Promise<Status>;
  create(password: string): Promise<Data>;
  unlock(password: string): Promise<Data>;
  lock(): Promise<void>;
  changePassword(current: string, next: string): Promise<void>;
  dispatch(action: Action): Promise<void>;
  /** Ohne `privateKey` bleibt der gespeicherte Schlüssel. */
  setAccess(config: { applicationId: string; privateKey?: string; redirectUrl: string }): Promise<void>;
  setFints(productId: string): Promise<void>;
  connectFints(login: FintsLogin): Promise<void>;
  answerBank(value: string): Promise<void>;
  banks(country: string): Promise<Bank[]>;
  connectBank(bank: Pick<Bank, 'name' | 'country'>, business: boolean): Promise<void>;
  /** Übernimmt die Adresse, die nach der Freigabe im Browser steht, aus der Zwischenablage. */
  finishBankPage(): Promise<void>;
  sync(): Promise<void>;
  cancelBank(): Promise<void>;
  reopenBankPage(): Promise<void>;
  removeConnection(accountId: string): Promise<void>;
  send(paymentId: string): Promise<void>;
  checkPayment(paymentId: string): Promise<void>;
  /** Holt Kurse für alle gehaltenen Wertpapiere mit ISIN oder Kürzel. `missing`: so viele haben keines von beiden. */
  updateQuotes(): Promise<{ updated: number; missing: number; problems: string[] }>;
  mcp(): Promise<McpInfo>;
  /** Macht das bisherige Kennwort ungültig. */
  renewMcpToken(): Promise<McpInfo>;
  saveFile(name: string, bytes: Uint8Array): Promise<boolean>;
  addStatement(id: string, bytes: Uint8Array): Promise<void>;
  readStatement(id: string): Promise<Uint8Array>;
  deleteStatement(id: string): Promise<void>;
  /** Lässt den Nutzer den Belegordner wählen. Liefert, ob einer gewählt wurde. */
  chooseReceiptFolder(): Promise<boolean>;
  /** Neue Belege im Ordner. Leer, solange kein Ordner gewählt ist. */
  receiptInbox(): Promise<InboxFile[]>;
  /** Hängt einen Beleg an einen Umsatz und legt die Datei unter „_zugeordnet“ ab. */
  attachReceipt(txId: string, source: ReceiptSource): Promise<void>;
  /** Löst die Zuordnung. Die Datei kommt zurück zu den neuen Belegen. */
  removeReceipt(id: string): Promise<void>;
  /** Stellt ein, wer Belege liest. Ohne `key` bleibt der gespeicherte Schlüssel, ein leerer löscht ihn. */
  setAi(config: { kind: 'anthropic' | 'lokal'; model: string; url?: string; key?: string }): Promise<void>;
  /** Lässt die KI einen neuen Beleg lesen und hängt ihn an den passenden Umsatz, wenn die Zuordnung eindeutig ist. */
  matchReceipt(name: string): Promise<MatchResult>;
  openReceipt(id: string): Promise<void>;
  openReceiptFolder(): Promise<void>;
  /** Der Pfad einer Datei, die auf das Fenster gezogen wurde. Leer, wenn sie keinen hat. */
  pathOf(file: File): string;
  backup(): Promise<boolean>;
  restore(password: string): Promise<Data | undefined>;
  onData(listener: (data: Data) => void): () => void;
  onBank(listener: (state: BankState) => void): () => void;
  onLocked(listener: () => void): () => void;
}

export const CALLS = [
  'status', 'create', 'unlock', 'lock', 'changePassword', 'dispatch', 'setAccess', 'setFints', 'connectFints', 'answerBank', 'banks', 'connectBank', 'finishBankPage', 'sync', 'cancelBank', 'reopenBankPage',
  'removeConnection', 'send', 'checkPayment', 'updateQuotes', 'mcp', 'renewMcpToken', 'saveFile', 'addStatement', 'readStatement', 'deleteStatement', 'backup', 'restore', 'chooseReceiptFolder', 'receiptInbox', 'attachReceipt', 'removeReceipt', 'setAi', 'matchReceipt', 'openReceipt', 'openReceiptFolder',
] as const satisfies (keyof Api)[];
