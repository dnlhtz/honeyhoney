import type { Payment, Template } from '../core/types.ts';
import type { BankSnapshot } from '../core/store.ts';

export interface BankSession {
  /** Öffnet die Anmelde- oder Freigabeseite im Browser des Nutzers. */
  open(url: string): void;
  signal: AbortSignal;
}

export type FormOutcome =
  | { state: 'fertig'; remoteId?: number; bankStatus?: string }
  | { state: 'fehler'; message: string }
  | { state: 'abgebrochen'; message: string }
  /** Das Ergebnis ließ sich nicht feststellen. Der Auftrag kann trotzdem ausgeführt sein. */
  | { state: 'unklar'; message: string };

/**
 * Alles, was die App von einem Bankzugang braucht. finAPI ist eine Umsetzung davon;
 * ein anderer Zugang (etwa FinTS) lässt sich daneben stellen, ohne den Rest zu ändern.
 */
export interface BankProvider {
  connect(session: BankSession): Promise<void>;
  /** Aktualisiert alle Bankverbindungen. Meldungen betreffen einzelne Banken, der Rest läuft weiter. */
  refresh(session: BankSession): Promise<string[]>;
  snapshot(since?: string): Promise<BankSnapshot>;
  disconnect(connectionId: number): Promise<void>;
  /** Meldet die Kennung des Vorgangs, bevor die Freigabeseite aufgeht. */
  submit(payment: Payment, remoteAccountId: number, session: BankSession, started: (formId: string) => Promise<void>): Promise<FormOutcome>;
  checkForm(formId: string, kind: Template['kind']): Promise<FormOutcome>;
  paymentStatus(kind: Template['kind'], remoteId: number): Promise<{ status: string; message?: string }>;
}

export class BankError extends Error {}
