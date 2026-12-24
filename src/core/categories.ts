import type { Category, Condition, Data, Rule, Tx } from './types.ts';
import { normalizeIban, parseAmount } from './format.ts';

export const TRANSFER_CATEGORY = 'umbuchung';

type Seed = [id: string, name: string, color: number, children?: [string, string][]];

const SEEDS: Seed[] = [
  ['einkommen', 'Einkommen', 5, [['gehalt', 'Gehalt'], ['erstattung', 'Erstattungen'], ['ertraege', 'Zinsen und Dividenden']]],
  ['wohnen', 'Wohnen', 0, [['miete', 'Miete'], ['energie', 'Strom und Heizung'], ['internet', 'Internet und Telefon']]],
  ['leben', 'Essen und Alltag', 1, [['supermarkt', 'Supermarkt'], ['restaurant', 'Restaurant und Café'], ['drogerie', 'Drogerie und Apotheke']]],
  ['mobil', 'Unterwegs', 2, [['bahn', 'Bahn und Bus'], ['auto', 'Auto'], ['reisen', 'Reisen']]],
  ['freizeit', 'Freizeit', 4, [['abos', 'Abos'], ['hobby', 'Hobby und Kultur'], ['einkauf', 'Einkäufe']]],
  ['vorsorge', 'Versicherung und Vorsorge', 6, [['versicherung', 'Versicherungen'], ['sparen', 'Sparen']]],
  ['abgaben', 'Steuern und Gebühren', 7, [['steuern', 'Steuern'], ['gebuehren', 'Bankgebühren']]],
];

export function defaultCategories(): Category[] {
  const out: Category[] = [];
  for (const [id, name, color, children = []] of SEEDS) {
    out.push({ id, name, color, inReports: true });
    for (const [cid, cname] of children) out.push({ id: cid, name: cname, parentId: id, color, inReports: true });
  }
  out.push({ id: TRANSFER_CATEGORY, name: 'Umbuchungen', color: 3, inReports: false });
  return out;
}

const wildcard = (pattern: string): RegExp =>
  new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'is');

function fieldText(tx: Tx, field: Condition['field']): string {
  switch (field) {
    case 'name': return tx.name;
    case 'zweck': return tx.purpose;
    case 'iban': return tx.iban ?? '';
    case 'buchungstext': return tx.bookingText ?? '';
    case 'glaeubiger': return tx.creditorId ?? '';
    default: return [tx.name, tx.purpose, tx.iban, tx.bookingText, tx.creditorId].filter(Boolean).join(' ');
  }
}

/** Liefert eine Meldung, wenn die Bedingung so nicht benutzbar ist. */
export function conditionProblem(c: Condition): string | undefined {
  if (!c.value.trim()) return 'Trage einen Vergleichswert ein.';
  if (c.field === 'betrag' && !['groesser', 'kleiner', 'ist'].includes(c.op)) return 'Beträge lassen sich nur mit „ist“, „größer als“ und „kleiner als“ vergleichen.';
  if (c.field !== 'betrag' && ['groesser', 'kleiner'].includes(c.op)) return '„Größer“ und „kleiner“ gehen nur bei Beträgen.';
  if (c.field === 'betrag' && parseAmount(c.value) === undefined) return 'Das ist kein Betrag.';
  if (c.op === 'regex') {
    try {
      new RegExp(c.value, 'i');
    } catch {
      return 'Der reguläre Ausdruck ist ungültig.';
    }
  }
  return undefined;
}

export function matches(tx: Tx, c: Condition): boolean {
  if (conditionProblem(c)) return false;
  if (c.field === 'betrag') {
    const value = parseAmount(c.value)!;
    return c.op === 'groesser' ? tx.amount > value : c.op === 'kleiner' ? tx.amount < value : tx.amount === value;
  }
  const iban = c.field === 'iban' && c.op !== 'regex';
  const text = fieldText(tx, c.field).toLowerCase();
  const value = (iban ? normalizeIban(c.value) : c.value.trim()).toLowerCase();
  switch (c.op) {
    case 'enthaelt': return text.includes(value);
    case 'ist': return text === value;
    case 'muster': return wildcard(value).test(text);
    case 'regex': return new RegExp(c.value, 'i').test(fieldText(tx, c.field));
    default: return false;
  }
}

export const ruleMatches = (tx: Tx, rule: Rule): boolean =>
  rule.conditions.length > 0 &&
  (rule.mode === 'alle' ? rule.conditions.every((c) => matches(tx, c)) : rule.conditions.some((c) => matches(tx, c)));

/** Wendet die Regeln der Reihe nach an; die erste passende gewinnt. */
export function categorize(transactions: Tx[], data: Pick<Data, 'rules' | 'accounts' | 'categories'>): Tx[] {
  const own = new Set(data.accounts.flatMap((a) => (a.iban ? [normalizeIban(a.iban)] : [])));
  const known = new Set(data.categories.map((c) => c.id));
  return transactions.map((tx) => {
    if (tx.categoryBy === 'hand' && (!tx.categoryId || known.has(tx.categoryId))) return tx;
    const rule = data.rules.find((r) => known.has(r.categoryId) && ruleMatches(tx, r));
    const isOwn = tx.iban && own.has(normalizeIban(tx.iban)) && known.has(TRANSFER_CATEGORY);
    const categoryId = rule?.categoryId ?? (isOwn ? TRANSFER_CATEGORY : undefined);
    if (categoryId === tx.categoryId && tx.categoryBy !== 'hand') return tx;
    return { ...tx, categoryId, categoryBy: categoryId ? 'regel' : undefined };
  });
}

/** Die Kategorie selbst und alles darunter. */
export function withDescendants(categories: Category[], id: string): Set<string> {
  const out = new Set([id]);
  let size = 0;
  while (size !== out.size) {
    size = out.size;
    for (const c of categories) if (c.parentId && out.has(c.parentId)) out.add(c.id);
  }
  return out;
}

export function rootOf(categories: Map<string, Category>, id: string): Category | undefined {
  let c = categories.get(id);
  for (let i = 0; c?.parentId && i < 20; i++) c = categories.get(c.parentId) ?? c;
  return c;
}

/** Kategorien in Baumreihenfolge mit Tiefe. */
export function categoryTree(categories: Category[]): { category: Category; depth: number }[] {
  const out: { category: Category; depth: number }[] = [];
  const walk = (parentId: string | undefined, depth: number) => {
    for (const c of categories) {
      if (c.parentId === parentId) {
        out.push({ category: c, depth });
        walk(c.id, depth + 1);
      }
    }
  };
  walk(undefined, 0);
  return out;
}

/** Teilt einen Umsatz in kategorisierte Teile auf; ohne Aufteilung ist es genau einer. */
export function parts(tx: Tx): { amount: number; categoryId?: string }[] {
  return tx.splits?.length ? tx.splits : [{ amount: tx.amount, categoryId: tx.categoryId }];
}
