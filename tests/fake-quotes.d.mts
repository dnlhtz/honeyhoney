export interface FakeQuotes {
  url: string;
  close(): void;
  state: {
    search: Record<string, { symbol: string; quoteType: string }[]>;
    charts: Record<string, { currency?: string; gmtoffset?: number; points: [string, number | null][]; now?: [string, number] }>;
    status: number;
    requests: { path: string; query: Record<string, string>; agent?: string }[];
  };
}
export function startFakeQuotes(): Promise<FakeQuotes>;
