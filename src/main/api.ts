import type { Data } from '../core/types.ts';
import type { Action } from '../core/store.ts';

export interface Status {
  vault: 'fehlt' | 'gesperrt' | 'offen';
  finapi?: { environment: 'sandbox' | 'live'; clientId: string };
}

export interface BankState {
  busy?: 'verbinden' | 'abrufen' | 'senden';
  /** Die Bankseite ist im Browser offen und wartet auf den Nutzer. */
  waiting: boolean;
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
  setFinapi(config: { environment: 'sandbox' | 'live'; clientId: string; clientSecret: string }): Promise<void>;
  connectBank(): Promise<void>;
  sync(): Promise<void>;
  cancelBank(): Promise<void>;
  reopenBankPage(): Promise<void>;
  removeConnection(accountId: string): Promise<void>;
  send(paymentId: string): Promise<void>;
  checkPayment(paymentId: string): Promise<void>;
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
  'status', 'create', 'unlock', 'lock', 'changePassword', 'dispatch', 'setFinapi', 'connectBank', 'sync', 'cancelBank', 'reopenBankPage',
  'removeConnection', 'send', 'checkPayment', 'saveFile', 'addStatement', 'readStatement', 'deleteStatement', 'backup', 'restore',
] as const satisfies (keyof Api)[];
