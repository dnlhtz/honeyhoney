import type { Account, Budget, Category, Data, Holding, Loan, Payment, Quote, Receipt, Rule, SecuritySymbol, Settings, Split, Statement, Template, Trade, Tx } from './types.ts';
import { categorize, defaultCategories, withDescendants } from './categories.ts';
import { loanProblems } from './loans.ts';

export function emptyData(): Data {
  return {
    version: 1, accounts: [], transactions: [], categories: defaultCategories(), rules: [], budgets: [], payments: [],
    templates: [], holdings: [], trades: [], quotes: [], symbols: [], statements: [], subscriptionMarks: {}, loans: [], receipts: [], baseRates: [], settings: { autoLockMinutes: 10, syncOnOpen: false },
  };
}

/** Was ein Abruf bei der Bank liefert. */
export interface BankSnapshot {
  accounts: Account[];
  transactions: Tx[];
  holdings: Holding[];
  at: string;
}

export type Action =
  | { type: 'account/save'; account: Account }
  | { type: 'account/delete'; id: string }
  | { type: 'account/move'; id: string; before?: string; group: string }
  | { type: 'tx/add'; transactions: Tx[] }
  | { type: 'tx/edit'; ids: string[]; changes: Partial<Pick<Tx, 'note' | 'done' | 'name' | 'purpose' | 'date' | 'valueDate' | 'amount'>> }
  | { type: 'tx/category'; ids: string[]; categoryId?: string }
  | { type: 'tx/auto'; ids: string[] }
  | { type: 'tx/split'; id: string; splits?: Split[] }
  | { type: 'tx/delete'; ids: string[] }
  | { type: 'category/save'; category: Category }
  | { type: 'category/delete'; id: string }
  | { type: 'rule/save'; rule: Rule }
  | { type: 'rule/delete'; id: string }
  | { type: 'rule/order'; ids: string[] }
  | { type: 'budget/save'; budget: Budget }
  | { type: 'loan/save'; loan: Loan }
  | { type: 'loan/delete'; id: string }
  | { type: 'receipt/add'; receipt: Receipt }
  | { type: 'receipt/remove'; id: string }
  /** Ohne `rate` wird der nachgetragene Wert entfernt. */
  | { type: 'baserate/save'; from: string; rate?: number }
  /** Ohne `mark` gilt wieder die Erkennung. */
  | { type: 'subscription/mark'; key: string; mark?: 'abo' | 'kein' }
  | { type: 'budget/delete'; id: string }
  | { type: 'payment/save'; payment: Payment }
  | { type: 'payment/delete'; id: string }
  | { type: 'template/save'; template: Template }
  | { type: 'template/delete'; id: string }
  | { type: 'trade/save'; trade: Trade }
  | { type: 'trade/add'; trades: Trade[] }
  | { type: 'trade/delete'; id: string }
  | { type: 'quote/save'; quotes: Quote[] }
  | { type: 'quote/fetched'; quotes: Quote[]; symbols: SecuritySymbol[]; at: string }
  /** Ein leeres Kürzel entfernt die Zuordnung, dann wird wieder über die ISIN gesucht. */
  | { type: 'symbol/save'; key: string; symbol: string }
  | { type: 'statement/add'; statement: Statement }
  | { type: 'statement/delete'; id: string }
  | { type: 'settings'; settings: Settings }
  | { type: 'bank'; snapshot: BankSnapshot }
  | { type: 'demo/load'; data: Data }
  | { type: 'demo/remove' };

function put<T extends { id: string }>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  return i < 0 ? [...list, item] : list.with(i, item);
}

const drop = <T extends { id: string }>(list: T[], id: string): T[] => list.filter((x) => x.id !== id);

/** Umsätze von der Bank sind unveränderlich, eigene Angaben dazu nicht. */
const isManual = (data: Data, tx: Tx): boolean => data.accounts.find((a) => a.id === tx.accountId)?.source.kind === 'manuell';

function removeAccounts(data: Data, gone: Set<string>): Data {
  const keep = (x: { accountId: string }) => !gone.has(x.accountId);
  return {
    ...data,
    accounts: data.accounts.filter((a) => !gone.has(a.id)),
    transactions: data.transactions.filter(keep),
    holdings: data.holdings.filter(keep),
    trades: data.trades.filter(keep),
    statements: data.statements.filter(keep),
    payments: data.payments.filter(keep),
    templates: data.templates.filter(keep),
  };
}

const recategorize = (data: Data): Data => ({ ...data, transactions: categorize(data.transactions, data) });

/**
 * Einzige Stelle, an der sich Daten ändern. Oberfläche und Hauptprozess rechnen mit derselben Funktion.
 * Jede Aktion darf zweimal ankommen, ohne dass sich das Ergebnis ändert.
 */
export function reduce(data: Data, action: Action): Data {
  const editTx = (ids: string[], change: (t: Tx) => Tx): Data => {
    const set = new Set(ids);
    return { ...data, transactions: data.transactions.map((t) => (set.has(t.id) ? change(t) : t)) };
  };
  switch (action.type) {
    case 'account/save': return recategorize({ ...data, accounts: put(data.accounts, action.account) });
    case 'account/delete': return removeAccounts(data, new Set([action.id]));
    case 'account/move': {
      const moving = data.accounts.find((a) => a.id === action.id);
      if (!moving || action.before === action.id) return data;
      const rest = drop(data.accounts, action.id);
      const at = action.before ? rest.findIndex((a) => a.id === action.before) : -1;
      return { ...data, accounts: rest.toSpliced(at < 0 ? rest.length : at, 0, { ...moving, group: action.group }) };
    }
    case 'tx/add': {
      const known = new Set(data.transactions.map((t) => t.id));
      return { ...data, transactions: [...data.transactions, ...categorize(action.transactions.filter((t) => !known.has(t.id)), data)] };
    }
    case 'tx/edit': {
      const { note, done, ...bankFields } = action.changes;
      return editTx(action.ids, (t) => ({
        ...t,
        ...('note' in action.changes ? { note } : {}),
        ...(done === undefined ? {} : { done }),
        ...(isManual(data, t) ? bankFields : {}),
        ...(isManual(data, t) && bankFields.amount !== undefined && bankFields.amount !== t.amount ? { splits: undefined } : {}),
      }));
    }
    case 'tx/category': return editTx(action.ids, (t) => ({ ...t, categoryId: action.categoryId, categoryBy: 'hand', splits: undefined }));
    case 'tx/auto': return recategorize(editTx(action.ids, (t) => ({ ...t, categoryBy: undefined, splits: undefined })));
    case 'tx/split': return editTx([action.id], (t) => {
      if (!action.splits?.length) return { ...t, splits: undefined };
      const sum = action.splits.reduce((s, p) => s + p.amount, 0);
      return sum === t.amount ? { ...t, splits: action.splits } : t;
    });
    case 'tx/delete': {
      const set = new Set(action.ids);
      return { ...data, transactions: data.transactions.filter((t) => !set.has(t.id) || !isManual(data, t)) };
    }
    case 'category/save': {
      const { category } = action;
      // Eine Kategorie kann nicht unter sich selbst hängen.
      if (category.parentId && withDescendants(data.categories, category.id).has(category.parentId)) return data;
      return { ...data, categories: put(data.categories, category) };
    }
    case 'category/delete': {
      const gone = withDescendants(data.categories, action.id);
      const clear = <T extends { categoryId?: string }>(x: T): T => (x.categoryId && gone.has(x.categoryId) ? { ...x, categoryId: undefined } : x);
      return recategorize({
        ...data,
        categories: data.categories.filter((c) => !gone.has(c.id)),
        rules: data.rules.filter((r) => !gone.has(r.categoryId)),
        budgets: data.budgets.filter((b) => !gone.has(b.categoryId)),
        transactions: data.transactions.map((t) => {
          const cleared = clear(t);
          return { ...cleared, categoryBy: cleared === t ? t.categoryBy : undefined, splits: t.splits?.map(clear) };
        }),
      });
    }
    case 'rule/save': return recategorize({ ...data, rules: put(data.rules, action.rule) });
    case 'rule/delete': return recategorize({ ...data, rules: drop(data.rules, action.id) });
    case 'rule/order': {
      const place = (r: Rule) => (action.ids.includes(r.id) ? action.ids.indexOf(r.id) : action.ids.length);
      return recategorize({ ...data, rules: data.rules.toSorted((a, b) => place(a) - place(b)) });
    }
    case 'subscription/mark': {
      const { [action.key]: _, ...rest } = data.subscriptionMarks;
      return { ...data, subscriptionMarks: action.mark ? { ...rest, [action.key]: action.mark } : rest };
    }
    case 'loan/save': {
      // Die Oberfläche prüft vorher und sagt, was fehlt. Hier kommt nur nichts Unstimmiges in den Tresor.
      const taken = new Set(data.loans.filter((l) => l.id !== action.loan.id).flatMap((l) => l.repayments.map((r) => r.txId)));
      const bad = loanProblems(action.loan).length > 0 || action.loan.repayments.some((r) => !Number.isInteger(r.amount) || r.amount <= 0 || (r.txId && taken.has(r.txId)));
      if (bad) return data;
      return { ...data, loans: put(data.loans, action.loan) };
    }
    case 'receipt/add': {
      const { receipt } = action;
      if (!receipt.file || !data.transactions.some((t) => t.id === receipt.txId) || data.receipts.some((r) => r.id === receipt.id || r.file === receipt.file)) return data;
      return { ...data, receipts: [...data.receipts, receipt] };
    }
    case 'receipt/remove': return { ...data, receipts: data.receipts.filter((r) => r.id !== action.id) };
    case 'baserate/save': {
      const rest = data.baseRates.filter((r) => r.from !== action.from);
      const valid = /^\d{4}-(01|07)-01$/.test(action.from) && action.rate !== undefined && action.rate >= -10 && action.rate <= 50;
      return { ...data, baseRates: valid ? [...rest, { from: action.from, rate: action.rate! }].sort((a, b) => a.from.localeCompare(b.from)) : rest };
    }
    case 'loan/delete': return { ...data, loans: data.loans.filter((l) => l.id !== action.id) };
    case 'budget/save': return { ...data, budgets: put(data.budgets, action.budget) };
    case 'budget/delete': return { ...data, budgets: drop(data.budgets, action.id) };
    case 'payment/save': return { ...data, payments: put(data.payments, action.payment) };
    case 'payment/delete': return { ...data, payments: data.payments.filter((p) => p.id !== action.id || p.status === 'freigabe') };
    case 'template/save': return { ...data, templates: put(data.templates, action.template) };
    case 'template/delete': return { ...data, templates: drop(data.templates, action.id) };
    case 'trade/save': return { ...data, trades: put(data.trades, action.trade) };
    case 'trade/add': {
      const known = new Set(data.trades.map((t) => t.id));
      return { ...data, trades: [...data.trades, ...action.trades.filter((t) => !known.has(t.id))] };
    }
    case 'trade/delete': return { ...data, trades: drop(data.trades, action.id) };
    case 'quote/save': return { ...data, quotes: withQuotes(data.quotes, action.quotes) };
    case 'quote/fetched': {
      const fresh = new Map(action.symbols.map((s) => [s.key, s]));
      return { ...data, quotes: withQuotes(data.quotes, action.quotes), symbols: [...data.symbols.filter((s) => !fresh.has(s.key)), ...fresh.values()], quotesAt: action.at };
    }
    case 'symbol/save': {
      const rest = data.symbols.filter((s) => s.key !== action.key);
      return { ...data, symbols: action.symbol.trim() ? [...rest, { key: action.key, symbol: action.symbol.trim(), manual: true }] : rest };
    }
    case 'statement/add': return { ...data, statements: put(data.statements, action.statement) };
    case 'statement/delete': return { ...data, statements: drop(data.statements, action.id) };
    case 'settings': return { ...data, settings: action.settings };
    case 'bank': return mergeBank(data, action.snapshot);
    case 'demo/load': return data.accounts.length ? data : { ...action.data, settings: data.settings };
    case 'demo/remove': {
      const cleaned = removeAccounts(data, new Set(data.accounts.filter((a) => a.source.kind === 'demo').map((a) => a.id)));
      return cleaned.accounts.length ? cleaned : { ...emptyData(), settings: data.settings };
    }
  }
}

/** Je Wertpapier und Tag gibt es einen Kurs, der neuere gewinnt. */
function withQuotes(old: Quote[], fresh: Quote[]): Quote[] {
  const id = (q: Quote) => `${q.key}|${q.date}`;
  const ids = new Set(fresh.map(id));
  return [...old.filter((q) => !ids.has(id(q))), ...new Map(fresh.map((q) => [id(q), q])).values()];
}

function mergeBank(data: Data, snap: BankSnapshot): Data {
  const oldAccounts = new Map(data.accounts.map((a) => [a.id, a]));
  const accounts = [...data.accounts];
  for (const fresh of snap.accounts) {
    const old = oldAccounts.get(fresh.id);
    // Name, Gruppe und Summenhaken gehören dem Nutzer.
    if (old) accounts[accounts.indexOf(old)] = { ...fresh, name: old.name, group: old.group, inTotal: old.inTotal };
    else accounts.push(fresh);
  }
  const byId = new Map(data.transactions.map((t) => [t.id, t]));
  for (const fresh of snap.transactions) {
    const old = byId.get(fresh.id);
    if (!old) {
      byId.set(fresh.id, fresh);
      continue;
    }
    byId.set(fresh.id, {
      ...fresh, note: old.note, done: old.done, categoryId: old.categoryId, categoryBy: old.categoryBy,
      splits: old.amount === fresh.amount ? old.splits : undefined,
    });
  }
  const synced = new Set(snap.accounts.map((a) => a.id));
  return recategorize({
    ...data,
    accounts,
    transactions: [...byId.values()],
    holdings: [...data.holdings.filter((h) => !synced.has(h.accountId)), ...snap.holdings],
    lastSync: snap.accounts.length ? snap.at : data.lastSync,
  });
}
