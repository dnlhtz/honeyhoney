import type { Data } from '../core/types.ts';
import type { Action } from '../core/store.ts';
import type { Bank, BankQuestion } from '../bank/provider.ts';
import type { FintsLogin } from '../bank/fints.ts';

export interface Status {
  vault: 'fehlt' | 'gesperrt' | 'offen';
  access?: { applicationId: string; redirectUrl: string };
  /** Die Registrierungsnummer für den direkten Bankzugang. */
  fints?: { productId: string };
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
  backup(): Promise<boolean>;
  restore(password: string): Promise<Data | undefined>;
  onData(listener: (data: Data) => void): () => void;
  onBank(listener: (state: BankState) => void): () => void;
  onLocked(listener: () => void): () => void;
}

export const CALLS = [
  'status', 'create', 'unlock', 'lock', 'changePassword', 'dispatch', 'setAccess', 'setFints', 'connectFints', 'answerBank', 'banks', 'connectBank', 'finishBankPage', 'sync', 'cancelBank', 'reopenBankPage',
  'removeConnection', 'send', 'checkPayment', 'updateQuotes', 'mcp', 'renewMcpToken', 'saveFile', 'addStatement', 'readStatement', 'deleteStatement', 'backup', 'restore',
] as const satisfies (keyof Api)[];
