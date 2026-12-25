import type { Data, Frequency, Order, PaymentFields, Tx } from './types.ts';
import { MONTHS, isValidIban, normalizeIban, parseAmount } from './format.ts';
import { addMonths, today } from './dates.ts';

export const FREQUENCIES: Record<Frequency, string> = {
  MONTHLY: 'Monatlich',
  EVERY_TWO_MONTHS: 'Alle zwei Monate',
  QUARTERLY: 'Vierteljährlich',
  SEMI_ANNUAL: 'Halbjährlich',
  ANNUAL: 'Jährlich',
};

export const paymentTotal = (p: Pick<PaymentFields, 'orders'>): number => p.orders.reduce((s, o) => s + o.amount, 0);

/** Prüft einen Auftrag vollständig; eine leere Liste heißt: sendbar. */
export function paymentProblems(p: PaymentFields, data: Pick<Data, 'accounts'>, day = today()): string[] {
  const out: string[] = [];
  const account = data.accounts.find((a) => a.id === p.accountId);
  if (!account) out.push('Wähle ein Konto aus.');
  else if (account.source.kind === 'manuell') out.push('Von einem manuell geführten Konto kann nicht gesendet werden.');
  if (account?.source.kind === 'bank') {
    const fints = account.source.provider === 'fints';
    if (p.kind !== 'ueberweisung') out.push('Daueraufträge und Lastschriften gehen über diesen Bankzugang nicht. Lege sie bei deiner Bank an.');
    if (p.orders.length > 1) out.push('Über diesen Bankzugang geht nur ein Empfänger je Überweisung.');
    if (!fints && p.orders.some((o) => o.endToEndId)) out.push('Über diesen Bankzugang lässt sich keine Referenz mitgeben. Schreibe sie in den Verwendungszweck.');
    if (fints && p.instant) out.push('Echtzeitüberweisungen gehen über die direkte Bankverbindung (FinTS) nicht.');
    if (fints && p.date && p.date > day) out.push('Über die direkte Bankverbindung (FinTS) lassen sich Überweisungen nicht vorausplanen. Sie gehen sofort raus.');
    if (fints && p.orders.some((o) => (o.endToEndId?.length ?? 0) > 35)) out.push('Die Referenz darf höchstens 35 Zeichen haben.');
    if (!account.iban) out.push('Von diesem Konto kennt HoneyHoney keine IBAN. Es kann nicht senden.');
  }
  if (!p.orders.length) out.push('Füge mindestens einen Empfänger hinzu.');
  if (p.kind === 'dauerauftrag' && p.orders.length > 1) out.push('Ein Dauerauftrag hat genau einen Empfänger.');
  p.orders.forEach((o, i) => {
    const who = p.orders.length > 1 ? `Position ${i + 1}: ` : '';
    if (!o.name.trim()) out.push(`${who}Der Name fehlt.`);
    else if (o.name.length > 70) out.push(`${who}Der Name darf höchstens 70 Zeichen haben.`);
    if (!isValidIban(o.iban)) out.push(`${who}Die IBAN stimmt nicht.`);
    if (!Number.isInteger(o.amount) || o.amount <= 0) out.push(`${who}Der Betrag muss größer als null sein.`);
    if (o.purpose.length > 140) out.push(`${who}Der Verwendungszweck darf höchstens 140 Zeichen haben.`);
    if (p.kind === 'lastschrift' && (!o.mandateId?.trim() || !o.mandateDate)) out.push(`${who}Mandatsreferenz und Mandatsdatum fehlen.`);
  });
  if (p.date && p.date < day) out.push('Der Ausführungstag liegt in der Vergangenheit.');
  if (p.instant && p.date && p.date > day) out.push('Echtzeitüberweisungen lassen sich nicht vorausplanen.');
  if (p.kind !== 'ueberweisung' && !p.date) out.push(p.kind === 'dauerauftrag' ? 'Der erste Ausführungstag fehlt.' : 'Der Einzugstag fehlt.');
  if (p.kind === 'dauerauftrag' && !p.frequency) out.push('Wähle, wie oft der Dauerauftrag läuft.');
  if (p.endDate && p.date && p.endDate <= p.date) out.push('Das Ende muss nach dem ersten Ausführungstag liegen.');
  if (p.kind === 'lastschrift' && !p.creditorId?.trim()) out.push('Die Gläubiger-ID fehlt.');
  return out;
}

/** Ersetzt {monat}, {monat-1}, {jahr}, {quartal} und {datum} in Vorlagen. */
export function fillPlaceholders(text: string, day = today()): string {
  return text.replace(/\{(monat|jahr|quartal|datum)([+-]\d{1,2})?\}/gi, (_, key: string, shift?: string) => {
    const n = Number(shift ?? 0);
    const month = day.slice(0, 7);
    switch (key.toLowerCase()) {
      case 'monat': {
        const m = addMonths(month, n);
        return `${MONTHS[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
      }
      case 'jahr': return String(Number(day.slice(0, 4)) + n);
      case 'quartal': {
        const m = addMonths(month, n * 3);
        return `Q${Math.ceil(Number(m.slice(5)) / 3)} ${m.slice(0, 4)}`;
      }
      default: return day.split('-').reverse().join('.');
    }
  });
}

/** Holt Empfänger, IBAN, Betrag und Zweck aus kopiertem Text, etwa einer Rechnung oder einem Girocode. */
export function readPaymentText(text: string): Partial<Order> {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  if (lines[0] === 'BCD' && lines[3] === 'SCT') {
    const amount = /^EUR(.+)$/.exec(lines[7] ?? '')?.[1];
    const cents = amount ? toCentsExact(amount) : undefined;
    return clean({ name: lines[5], iban: normalizeIban(lines[6] ?? ''), amount: cents, purpose: lines[10] || lines[9] });
  }
  const out: Partial<Order> = {};
  const candidates = text.toUpperCase().match(/[A-Z]{2}\d{2}(?:[ \u00a0]?[A-Z0-9]){11,30}/g) ?? [];
  for (const candidate of candidates) {
    const compact = normalizeIban(candidate);
    // Direkt folgender Text kann an der IBAN kleben, deshalb von hinten kürzen.
    for (let n = compact.length; n >= 15 && !out.iban; n--) if (isValidIban(compact.slice(0, n))) out.iban = compact.slice(0, n);
    if (out.iban) break;
  }
  const labelled = (keys: string): string | undefined =>
    new RegExp(`^\\s*(?:${keys})\\s*[:\\t]\\s*(.+)$`, 'im').exec(text)?.[1]?.trim();
  out.name = labelled('empfänger(?:in)?|zahlungsempfänger|kontoinhaber(?:in)?|name|begünstigter?');
  out.purpose = labelled('verwendungszweck|zweck|betreff|referenz') ??
    /\b((?:rechnungs?|rg|re|kunden)[-. ]?(?:nr|nummer)\.?\s*:?\s*[\w/-]+)/i.exec(text)?.[1];
  const labelledAmount = labelled('(?:rechnungs|gesamt|zahl|end)?(?:betrag|summe)|gesamt|zu zahlen');
  const amounts = [...text.matchAll(/(\d{1,3}(?:\.\d{3})*,\d{2}|\d+[.,]\d{2})\s*(?:€|EUR)|(?:€|EUR)\s*(\d{1,3}(?:\.\d{3})*,\d{2}|\d+[.,]\d{2})/gi)]
    .map((m) => parseAmount(m[1] ?? m[2]!)!);
  out.amount = (labelledAmount ? parseAmount(labelledAmount) : undefined) ?? (amounts.length ? Math.max(...amounts) : undefined);
  return clean(out);
}

const toCentsExact = (s: string): number | undefined => (/^\d+(\.\d{1,2})?$/.test(s) ? Math.round(Number(s) * 100) : undefined);

function clean(o: Partial<Order>): Partial<Order> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== ''));
}

export function paymentFromTx(tx: Tx): PaymentFields {
  return {
    kind: 'ueberweisung',
    accountId: tx.accountId,
    instant: false,
    orders: [{ name: tx.name, iban: tx.iban ?? '', amount: Math.abs(tx.amount), purpose: tx.purpose.slice(0, 140) }],
  };
}

export interface Recurring {
  name: string;
  amount: number;
  everyMonths: number;
  next: string;
  categoryId?: string;
}

/** Findet regelmäßige Abbuchungen: gleicher Empfänger, gleicher Rhythmus, ähnlicher Betrag. */
export function findRecurring(transactions: Tx[], day = today()): Recurring[] {
  const groups = new Map<string, Tx[]>();
  for (const t of transactions) {
    if (t.amount >= 0 || !t.name) continue;
    const key = (t.creditorId ?? t.name).toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const out: Recurring[] = [];
  for (const list of groups.values()) {
    if (list.length < 3) continue;
    list.sort((a, b) => a.date.localeCompare(b.date));
    const recent = list.slice(-4);
    const last = recent.at(-1)!;
    const gaps = recent.slice(1).map((t, i) => (Date.parse(t.date) - Date.parse(recent[i]!.date)) / 86_400_000);
    const everyMonths = [1, 2, 3, 6, 12].find((m) => gaps.every((g) => Math.abs(g - m * 30.44) <= 6));
    if (!everyMonths) continue;
    if (recent.some((t) => Math.abs(t.amount - last.amount) > Math.abs(last.amount) * 0.25)) continue;
    const month = addMonths(last.date.slice(0, 7), everyMonths);
    const next = `${month}-${String(Math.min(28, Number(last.date.slice(8)))).padStart(2, '0')}`;
    // Seit über einem halben Rhythmus ausgeblieben: gilt als beendet.
    if ((Date.parse(day) - Date.parse(next)) / 86_400_000 > everyMonths * 15) continue;
    out.push({ name: last.name, amount: last.amount, everyMonths, next, categoryId: last.categoryId });
  }
  return out.sort((a, b) => a.next.localeCompare(b.next));
}
