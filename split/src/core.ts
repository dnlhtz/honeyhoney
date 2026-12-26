/** Rechenkern ohne Oberfläche und Netz. Beträge sind ganze Cent, Tage sind Text im Format JJJJ-MM-TT. */

export interface Group { id: string; name: string; created_by: string | null }

export interface Member {
  id: string;
  group_id: string;
  name: string;
  /** Leer, solange die Person kein eigenes Konto verbunden hat. */
  user_id: string | null;
  /** Anteil, mit dem neue Ausgaben vorbelegt werden. */
  weight: number;
}

export type Kind = 'ausgabe' | 'einnahme' | 'ausgleich';

export interface Share { member: string; amount: number; weight?: number }

export interface Entry {
  id: string;
  group_id: string;
  kind: Kind;
  title: string;
  /** Immer positiv, die Richtung steckt in `kind`. */
  amount: number;
  date: string;
  /** Wer bezahlt hat. Bei einer Einnahme: wer das Geld bekommen hat. */
  payer_id: string;
  mode: 'anteile' | 'betraege';
  shares: Share[];
  category: string | null;
  note: string | null;
  deleted_at: string | null;
  /** Fehlt, solange der Eintrag noch nicht beim Server war. */
  updated_at?: string;
}

/**
 * Teilt einen Betrag nach Anteilen. Die Summe stimmt immer auf den Cent.
 * Übrige Cent gehen an die größten Reste; bei Gleichstand entscheidet `seed`, damit nicht immer dieselbe Person sie trägt.
 */
export function splitByWeight(amount: number, parts: { member: string; weight: number }[], seed: string): Share[] {
  const used = parts.filter((p) => p.weight > 0);
  const total = used.reduce((s, p) => s + p.weight, 0);
  if (!total) return [];
  const turn = [...seed].reduce((s, c) => s + c.charCodeAt(0), 0) % used.length;
  const shares = used.map((p) => ({ member: p.member, amount: Math.floor((amount * p.weight) / total), weight: p.weight }));
  const left = amount - shares.reduce((s, p) => s + p.amount, 0);
  const order = used
    .map((p, i) => ({ i, rest: (amount * p.weight) % total, place: (i - turn + used.length) % used.length }))
    .sort((a, b) => b.rest - a.rest || a.place - b.place);
  for (const { i } of order.slice(0, left)) shares[i]!.amount += 1;
  return shares;
}

/** Stand je Person: positiv bekommt Geld, negativ schuldet Geld. Die Summe ist immer null. */
export function balances(members: Member[], entries: Entry[]): Map<string, number> {
  const out = new Map(members.map((m) => [m.id, 0]));
  const add = (id: string, cents: number) => out.set(id, (out.get(id) ?? 0) + cents);
  for (const e of entries) {
    if (e.deleted_at) continue;
    const sign = e.kind === 'einnahme' ? -1 : 1;
    add(e.payer_id, sign * e.amount);
    for (const s of e.shares) add(s.member, -sign * s.amount);
  }
  return out;
}

export interface Transfer { from: string; to: string; amount: number }

/** Wer wem wie viel zahlt, damit alle bei null sind. Höchstens eine Zahlung weniger als Personen. */
export function settle(standing: Map<string, number>): Transfer[] {
  const by = (sign: number) => [...standing].filter(([, c]) => c * sign > 0).map(([id, c]) => ({ id, open: Math.abs(c) }));
  const debtors = by(-1);
  const creditors = by(1);
  const out: Transfer[] = [];
  const pay = (d: { id: string; open: number }, c: { id: string; open: number }) => {
    const amount = Math.min(d.open, c.open);
    out.push({ from: d.id, to: c.id, amount });
    d.open -= amount;
    c.open -= amount;
  };
  // Zuerst Paare, die sich genau aufheben, dann die größten Beträge.
  for (const d of debtors) {
    const c = creditors.find((x) => x.open === d.open);
    if (c && d.open) pay(d, c);
  }
  for (;;) {
    const d = debtors.reduce((a, b) => (b.open > a.open ? b : a), { id: '', open: 0 });
    const c = creditors.reduce((a, b) => (b.open > a.open ? b : a), { id: '', open: 0 });
    if (!d.open || !c.open) return out;
    pay(d, c);
  }
}

/** Was die Gruppe ausgegeben hat und welcher Teil davon auf eine Person entfällt. Rückzahlungen zählen nicht. */
export function totals(entries: Entry[], member?: string): { all: number; mine: number } {
  let all = 0;
  let mine = 0;
  for (const e of entries) {
    if (e.deleted_at || e.kind === 'ausgleich') continue;
    const sign = e.kind === 'einnahme' ? -1 : 1;
    all += sign * e.amount;
    mine += sign * (e.shares.find((s) => s.member === member)?.amount ?? 0);
  }
  return { all, mine };
}

/** Legt eigene, noch nicht gesendete Änderungen über den Stand vom Server. */
export function overlay(server: Entry[], pending: Entry[]): Entry[] {
  const byId = new Map(server.map((e) => [e.id, e]));
  for (const e of pending) byId.set(e.id, e);
  return [...byId.values()];
}

/** Neueste zuerst. Am selben Tag steht oben, was zuletzt geändert wurde; Ungesendetes ganz oben. */
export function newestFirst(entries: Entry[]): Entry[] {
  const at = (e: Entry) => e.updated_at ?? '9999';
  return entries.filter((e) => !e.deleted_at).sort((a, b) => b.date.localeCompare(a.date) || at(b).localeCompare(at(a)));
}

const cents = (n: number) => `${n < 0 ? '-' : ''}${Math.floor(Math.abs(n) / 100)},${String(Math.abs(n) % 100).padStart(2, '0')}`;

/** Tabelle mit einer Spalte je Person. Text, der wie eine Formel beginnt, wird entschärft. */
export function toCsv(members: Member[], entries: Entry[], categoryName: (id: string) => string): string {
  const text = (s: string) => `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  const name = (id: string) => members.find((m) => m.id === id)?.name ?? '';
  const head = ['Datum', 'Art', 'Titel', 'Kategorie', 'Bezahlt von', 'Betrag', ...members.map((m) => `Anteil ${m.name}`), 'Notiz'].map(text);
  const rows = newestFirst(entries).map((e) => [
    e.date, text(e.kind), text(e.title), text(e.category ? categoryName(e.category) : ''), text(name(e.payer_id)), cents(e.amount),
    ...members.map((m) => cents(e.shares.find((s) => s.member === m.id)?.amount ?? 0)), text(e.note ?? ''),
  ]);
  return `\uFEFF${[head, ...rows].map((r) => r.join(';')).join('\r\n')}\r\n`;
}
