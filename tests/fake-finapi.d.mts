export interface FakeFinapi {
  url: string;
  close(): void;
  state: {
    users: unknown[]; connections: unknown[]; transactions: unknown[]; formResult: string; taskResult: string; paymentStatus: string; rejectNextUserToken: boolean;
    requests: { method: string; path: string; query: Record<string, string>; body: any }[];
  };
}
export function startFakeFinapi(): Promise<FakeFinapi>;
export function tx(id: number, date: string, amount: number, name: string, purpose: string): unknown;
