import type { Account, Budget, Category, Data, Tx } from './types.ts';
import { depotValue } from './depot.ts';
import { today } from './dates.ts';
import { addDays, monthsIn, periodAt, type Period } from './dates.ts';
import { parts, rootOf, withDescendants } from './categories.ts';

type Depots = Pick<Data, 'trades' | 'quotes'>;

/** Depots mit eigenen Buchungen zählen mit ihrem heutigen Wert. */
export function balanceOf(account: Account, transactions: Tx[], depots?: Depots): number {
  const trades = account.type === 'depot' && depots ? depots.trades.filter((t) => t.accountId === account.id) : [];
  if (trades.length) return depotValue(trades, depots!.quotes, today());
  if (account.source.kind !== 'manuell') return account.balance;
  return transactions.reduce((sum, t) => (t.accountId === account.id ? sum + t.amount : sum), account.balance);
}

/** Saldo am Ende jedes Tages, vom heutigen Saldo rückwärts gerechnet. Depots zählen mit ihrem heutigen Wert. */
export function balanceHistory(accounts: Account[], transactions: Tx[], from: string, to: string, depots?: Depots): { date: string; balance: number }[] {
  const ids = new Set(accounts.map((a) => a.id));
  let balance = accounts.reduce((s, a) => s + balanceOf(a, transactions, depots), 0);
  const byDay = new Map<string, number>();
  for (const t of transactions) {
    if (!ids.has(t.accountId)) continue;
    if (t.date > to) balance -= t.amount;
    else byDay.set(t.date, (byDay.get(t.date) ?? 0) + t.amount);
  }
  const out: { date: string; balance: number }[] = [];
  for (let d = to; d >= from; d = addDays(d, -1)) {
    out.push({ date: d, balance });
    balance -= byDay.get(d) ?? 0;
  }
  return out.reverse();
}

interface Part {
  amount: number;
  categoryId?: string;
  date: string;
}

/** Nur Teile, die in Auswertungen zählen. Umbuchungen und ausgeblendete Kategorien fallen heraus. */
function reportParts(transactions: Tx[], categories: Category[], range: { from: string; to: string }): Part[] {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const counts = (id?: string): boolean => {
    for (let c = id ? byId.get(id) : undefined, i = 0; c && i < 20; c = c.parentId ? byId.get(c.parentId) : undefined, i++) {
      if (!c.inReports) return false;
    }
    return true;
  };
  return transactions
    .filter((t) => t.date >= range.from && t.date <= range.to)
    .flatMap((t) => parts(t).filter((p) => counts(p.categoryId)).map((p) => ({ ...p, date: t.date })));
}

export function monthlyFlow(transactions: Tx[], categories: Category[], range: Period): { month: string; income: number; spending: number }[] {
  const rows = new Map(monthsIn(range).map((m) => [m, { month: m, income: 0, spending: 0 }]));
  for (const p of reportParts(transactions, categories, range)) {
    const row = rows.get(p.date.slice(0, 7))!;
    if (p.amount > 0) row.income += p.amount;
    else row.spending -= p.amount;
  }
  return [...rows.values()];
}

export interface CategorySum {
  category?: Category;
  amount: number;
  children: { category: Category; amount: number }[];
}

/** Summen je Hauptkategorie, größte zuerst. Erstattungen mindern die Ausgaben ihrer Kategorie. */
export function categorySums(transactions: Tx[], categories: Category[], range: Period, direction: 'ausgaben' | 'einnahmen'): CategorySum[] {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const sums = new Map<string, number>();
  for (const p of reportParts(transactions, categories, range)) {
    // Ohne Kategorie gibt es nichts zu verrechnen: Eingänge und Ausgänge getrennt zählen.
    const key = p.categoryId && byId.has(p.categoryId) ? p.categoryId : p.amount < 0 ? '-' : '+';
    sums.set(key, (sums.get(key) ?? 0) + p.amount);
  }
  const roots = new Map<string, CategorySum>();
  for (const [id, amount] of sums) {
    const root = byId.has(id) ? rootOf(byId, id)! : undefined;
    const key = root?.id ?? id;
    const row = roots.get(key) ?? { category: root, amount: 0, children: [] };
    row.amount += amount;
    if (root) row.children.push({ category: byId.get(id)!, amount });
    roots.set(key, row);
  }
  const sign = direction === 'ausgaben' ? -1 : 1;
  return [...roots.values()]
    .filter((r) => r.amount * sign > 0)
    .map((r) => ({
      ...r,
      amount: r.amount * sign,
      children: r.children.map((c) => ({ ...c, amount: c.amount * sign })).sort((a, b) => b.amount - a.amount),
    }))
    .sort((a, b) => b.amount - a.amount);
}

export function budgetState(budget: Budget, data: Pick<Data, 'transactions' | 'categories'>, day: string): { spent: number; left: number; period: Period } {
  const period = periodAt(budget.period, day);
  const ids = withDescendants(data.categories, budget.categoryId);
  let spent = 0;
  for (const t of data.transactions) {
    if (t.date < period.from || t.date > period.to) continue;
    for (const p of parts(t)) if (p.categoryId && ids.has(p.categoryId)) spent -= p.amount;
  }
  return { spent, left: budget.amount - spent, period };
}
