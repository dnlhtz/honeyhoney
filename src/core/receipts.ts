import type { Receipt, Tx } from './types.ts';
import { addDays } from './dates.ts';

/** Was die KI aus einem Beleg liest. Unbekanntes fehlt. */
export interface ReceiptFacts {
  /** Gesamtbetrag in Cent, ohne Vorzeichen. */
  amount?: number;
  /** Währung nach ISO 4217. */
  currency?: string;
  /** Rechnungs- oder Kaufdatum, JJJJ-MM-TT. */
  date?: string;
  /** Wer die Rechnung gestellt oder das Geld bekommen hat. */
  issuer?: string;
  /** Rechnungs- oder Belegnummer. */
  number?: string;
}

export type ReceiptMatch =
  | { tx: Tx; why: string }
  | { tx?: undefined; why: string };

const WORDS = new Set(['gmbh', 'ag', 'kg', 'ug', 'ohg', 'mbh', 'co', 'se', 'ltd', 'inc', 'und', 'the', 'der', 'die', 'das', 'von', 'europe', 'germany', 'deutschland', 'payments', 'services']);
const tokens = (text: string): string[] => text.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !WORDS.has(w));
const squash = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/** So gut passt ein Umsatz über den Betrag hinaus zum Beleg: Belegnummer im Zweck, Name des Ausstellers, Nähe zum Datum. */
function score(facts: ReceiptFacts, tx: Tx): number {
  const hay = `${tx.name} ${tx.purpose}`;
  let points = 0;
  if (facts.number && facts.number.length >= 4 && squash(hay).includes(squash(facts.number))) points += 6;
  if (facts.issuer) {
    const have = new Set(tokens(hay));
    points += Math.min(4, tokens(facts.issuer).filter((w) => have.has(w)).length * 2);
  }
  return points;
}

/**
 * Sucht den Umsatz zu einem Beleg. Der Betrag muss auf den Cent stimmen, der Umsatz liegt zwischen 10 Tagen vor und 90 Tagen nach dem Belegdatum
 * und hat noch keinen Beleg. Bleiben mehrere übrig, entscheidet Belegnummer oder Name. Ist das nicht eindeutig, wird nichts zugeordnet.
 */
export function matchReceipt(facts: ReceiptFacts, transactions: Tx[], receipts: Receipt[]): ReceiptMatch {
  if (!facts.amount) return { why: 'Auf dem Beleg war kein Betrag zu erkennen.' };
  const taken = new Set(receipts.map((r) => r.txId));
  const currency = facts.currency?.toUpperCase();
  const from = facts.date && addDays(facts.date, -10);
  const to = facts.date && addDays(facts.date, 90);
  const candidates = transactions
    .filter((t) => Math.abs(t.amount) === facts.amount && (!currency || t.currency === currency) && !taken.has(t.id) && (!from || (t.date >= from && t.date <= to!)))
    .map((tx) => ({ tx, points: score(facts, tx), gap: facts.date ? Math.abs(Date.parse(tx.date) - Date.parse(facts.date)) : 0 }))
    .sort((a, b) => b.points - a.points || a.gap - b.gap);
  const [best, second] = candidates;
  if (!best) return { why: currency && currency !== 'EUR' ? `Kein Umsatz über diesen Betrag in ${currency} gefunden. Bei fremder Währung bucht die Bank meist einen umgerechneten Betrag ab.` : 'Kein Umsatz mit diesem Betrag im Zeitraum um das Belegdatum gefunden. Vielleicht ist er noch nicht gebucht.' };
  // Ohne Datum auf dem Beleg reicht der Betrag allein nicht: Dann muss auch der Name oder die Nummer passen.
  if (!facts.date && best.points === 0) return { why: 'Der Beleg hat kein Datum, und kein Umsatz mit diesem Betrag nennt den Aussteller.' };
  if (second && second.points === best.points) return { why: `${candidates.length} Umsätze haben diesen Betrag, und keiner passt klar besser.` };
  return { tx: best.tx, why: best.points >= 6 ? 'Betrag und Belegnummer stimmen.' : best.points > 0 ? 'Betrag und Name stimmen.' : 'Der einzige Umsatz mit diesem Betrag im Zeitraum.' };
}
