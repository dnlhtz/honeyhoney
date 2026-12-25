import type { FinTSConfig } from 'lib-fints';
import type { FintsClient } from '../src/bank/fints.ts';

export const state: { calls: { name: string; [key: string]: unknown }[]; logins: number; transfers: { name: string; iban: string; amount: number; endToEndId: string; account: string }[] };
export function client(config: FinTSConfig): FintsClient;
