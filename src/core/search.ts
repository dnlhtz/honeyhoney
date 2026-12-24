import type { Account, Category, Tx } from './types.ts';
import { parseAmount } from './format.ts';
import { withDescendants } from './categories.ts';

interface Context {
  accounts: Account[];
  categories: Category[];
}

type Test = (tx: Tx) => boolean;

const haystack = (tx: Tx): string =>
  [tx.name, tx.purpose, tx.iban, tx.bookingText, tx.note, tx.endToEndId, tx.mandateId, tx.creditorId, ...(tx.splits ?? []).map((s) => s.note)]
    .filter(Boolean).join('\n').toLowerCase();

function token(raw: string, ctx: Context): Test {
  if (raw.length > 1 && raw.startsWith('-') && parseAmount(raw) === undefined) {
    const inner = token(raw.slice(1), ctx);
    return (tx) => !inner(tx);
  }
  const compare = /^([<>])(.+)$/.exec(raw);
  if (compare) {
    const limit = parseAmount(compare[2]!);
    if (limit !== undefined) return (tx) => (compare[1] === '>' ? Math.abs(tx.amount) > limit : Math.abs(tx.amount) < limit);
  }
  const keyed = /^(kategorie|konto|notiz):(.+)$/i.exec(raw);
  if (keyed) {
    const value = keyed[2]!.toLowerCase();
    if (keyed[1]!.toLowerCase() === 'notiz') return (tx) => (tx.note ?? '').toLowerCase().includes(value);
    if (keyed[1]!.toLowerCase() === 'konto') {
      const ids = new Set(ctx.accounts.filter((a) => a.name.toLowerCase().includes(value)).map((a) => a.id));
      return (tx) => ids.has(tx.accountId);
    }
    if (value === 'keine') return (tx) => !tx.categoryId && !tx.splits?.length;
    const ids = new Set(
      ctx.categories.filter((c) => c.name.toLowerCase().includes(value)).flatMap((c) => [...withDescendants(ctx.categories, c.id)]),
    );
    return (tx) => (tx.splits?.length ? tx.splits.some((s) => s.categoryId && ids.has(s.categoryId)) : !!tx.categoryId && ids.has(tx.categoryId));
  }
  const text = raw.toLowerCase();
  const amount = /[.,]\d{2}$/.test(raw) ? parseAmount(raw) : undefined;
  return (tx) => haystack(tx).includes(text) || (amount !== undefined && Math.abs(tx.amount) === Math.abs(amount));
}

/** Alle Suchbegriffe müssen zutreffen. Anführungszeichen halten Wörter zusammen. */
export function search(query: string, ctx: Context): Test {
  const tokens = [...query.matchAll(/(-?(?:\w+:)?)"([^"]+)"|(\S+)/g)].map((m) => m[3] ?? `${m[1]}${m[2]}`);
  const tests = tokens.map((t) => token(t, ctx));
  return (tx) => tests.every((t) => t(tx));
}
