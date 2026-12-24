export interface FakeBank {
  url: string;
  applicationId: string;
  privateKey: string;
  close(): void;
  state: {
    transactions: Record<string, unknown>[]; sessions: Map<string, string>; valid: boolean; paymentStatus: string; rateLimited: boolean; tooEarly: boolean;
    requests: { method: string; path: string; query: Record<string, string>; body: any }[];
  };
  /** Adresse, zu der die Bankseite nach der Freigabe weiterleiten würde. */
  lastPage(): string;
  approve(pageUrl: string, query?: Record<string, string>): string;
}
export function startFakeBank(): Promise<FakeBank>;
export function tx(date: string, amount: number, name: string, purpose: string, ref?: string): Record<string, unknown>;
