import type { FinTSConfig } from 'lib-fints';
import type { FintsClient } from '../src/bank/fints.ts';

export const state: { calls: { name: string; [key: string]: unknown }[]; logins: number };
export function client(config: FinTSConfig): FintsClient;
