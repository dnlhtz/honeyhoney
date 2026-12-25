import type { Payment } from '../core/types.ts';
import type { BankSnapshot } from '../core/store.ts';

/** Eine Rückfrage an den Nutzer mitten in einem Bankvorgang. */
export interface BankQuestion {
  /** freigabe: Der Nutzer bestätigt, dass er den Vorgang in der App seiner Bank freigegeben hat. */
  /** entscheidung: Die erste Auswahl führt fort, die zweite bricht ab. Beide stehen als Knöpfe da, nichts ist vorgewählt. */
  kind: 'pin' | 'tan' | 'wahl' | 'freigabe' | 'entscheidung';
  title: string;
  text?: string;
  options?: { value: string; label: string }[];
  /** Bild für photoTAN, als data:-Adresse. */
  image?: string;
}

export interface BankSession {
  /** Stellt dem Nutzer eine Rückfrage und liefert seine Antwort. */
  ask(question: BankQuestion): Promise<string>;
  /** Öffnet die Anmelde- oder Freigabeseite im Browser und liefert die Adresse, zu der sie am Ende weiterleitet. */
  authorize(url: string): Promise<URL>;
  signal: AbortSignal;
}

export interface Bank {
  name: string;
  country: string;
  business: boolean;
  personal: boolean;
}

export type PaymentOutcome =
  /** pending: angenommen, aber noch nicht endgültig ausgeführt. */
  | { state: 'fertig'; pending: boolean }
  | { state: 'fehler'; message: string }
  /** Das Ergebnis ließ sich nicht feststellen. Der Auftrag kann trotzdem ausgeführt sein. */
  | { state: 'unklar'; message: string };

/** Alles, was die App von einem Bankzugang braucht. Ein weiterer Zugang (etwa FinTS) lässt sich daneben stellen. */
export interface BankProvider {
  banks(country: string): Promise<Bank[]>;
  /** Liefert die Kennung der neuen Verbindung. */
  connect(bank: Pick<Bank, 'name' | 'country'>, business: boolean, session: BankSession): Promise<string>;
  /** Holt Konten und Umsätze, ohne `only` von allen Banken. Meldungen betreffen einzelne Banken, der Rest läuft weiter. */
  fetch(since: (accountId: string) => string | undefined, session: BankSession, only?: string): Promise<{ snapshot: BankSnapshot; problems: string[] }>;
  disconnect(connectionId: string): Promise<void>;
  /** Meldet die Kennung des Auftrags, bevor die Freigabeseite aufgeht. */
  submit(payment: Payment, iban: string, connectionId: string, session: BankSession, started: (remoteId: string) => Promise<void>): Promise<PaymentOutcome>;
  paymentStatus(remoteId: string): Promise<PaymentOutcome>;
}

export class BankError extends Error {
  code?: string;
  constructor(message: string, options?: ErrorOptions & { code?: string }) {
    super(message, options);
    this.code = options?.code;
  }
}
