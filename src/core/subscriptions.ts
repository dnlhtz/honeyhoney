import type { Data, Tx } from './types.ts';
import { TRANSFER_CATEGORY } from './categories.ts';
import { addDays, today } from './dates.ts';

export type Rhythm = 'woche' | 1 | 2 | 3 | 6 | 12;

export const RHYTHMS: Record<Rhythm, string> = { woche: 'wöchentlich', 1: 'monatlich', 2: 'alle zwei Monate', 3: 'vierteljährlich', 6: 'halbjährlich', 12: 'jährlich' };

/** Eine Abbuchung, die im festen Rhythmus wiederkommt. Beträge in Cent, als positive Zahl. */
export interface Subscription {
  /** Bleibt gleich, solange Empfänger und Größenordnung des Betrags gleich bleiben. Daran hängt die Entscheidung des Nutzers. */
  key: string;
  name: string;
  amount: number;
  rhythm: Rhythm;
  perMonth: number;
  perYear: number;
  last: string;
  next: string;
  since: string;
  count: number;
  accountId: string;
  categoryId?: string;
  /** abo: Streaming, Software, Mitgliedschaft und Ähnliches. fix: andere feste Kosten wie Miete oder Strom. */
  kind: 'abo' | 'fix';
  /** hand: Der Nutzer hat entschieden, ob es ein Abo ist. */
  by: 'erkannt' | 'hand';
  /** Der Betrag davor, wenn sich der Preis zuletzt geändert hat. */
  previousAmount?: number;
}

const DAYS: [Rhythm, number, number][] = [['woche', 7, 1], [1, 30.44, 6], [2, 60.88, 7], [3, 91.3, 8], [6, 182.6, 10], [12, 365.25, 12]];
const PER_YEAR: Record<Rhythm, number> = { woche: 52, 1: 12, 2: 6, 3: 4, 6: 2, 12: 1 };

/** Anbieter und Wörter, bei denen eine regelmäßige Abbuchung fast immer ein Abo ist. */
const ABO_WORDS = /\b(\w*abo(?:nnement|s)?|subscription|mitglied\w*|membership|premium|streaming|flatrate|netflix|spotify|disney|dazn|sky|wow tv|joyn|rtl\+?|paramount|crunchyroll|youtube|google one|google storage|icloud|apple\.com|itunes|amazon prime|prime video|audible|kindle|deezer|tidal|adobe|microsoft|office 365|dropbox|openai|chatgpt|anthropic|claude|github|notion|figma|canva|1password|bitwarden|nordvpn|patreon|steady|substack|medium|duolingo|headspace|calm|strava|komoot|playstation|xbox|nintendo|zeit online|spiegel|faz|sueddeutsche|nytimes|new york times|economist|mcfit|fitx|urban sports|fitness\w*|clever fit|john reed|hellofresh|blinkist|linkedin|xing|parship|tinder|bumble|zoom|slack|atlassian|jetbrains|setapp|proton|hetzner|ionos|strato)\b/i;
const ABO_CATEGORIES = /abo|streaming|mitglied|software/i;

const days = (a: string, b: string): number => (Date.parse(b) - Date.parse(a)) / 86_400_000;
/** Kartenumsätze tragen oft Nummern und Orte im Namen. Übrig bleiben die ersten drei Wörter. */
const nameKey = (name: string): string => name.toLowerCase().replace(/[^a-zäöüß ]+/g, ' ').split(' ').filter((w) => w.length > 1).slice(0, 3).join(' ');

/** Findet, was regelmäßig abgebucht wird und noch läuft. `marks` sind die Entscheidungen des Nutzers je Kennung. */
export function findSubscriptions(data: Pick<Data, 'transactions' | 'categories'> & { subscriptionMarks?: Record<string, 'abo' | 'kein'> }, day = today()): Subscription[] {
  const groups = new Map<string, Tx[]>();
  for (const t of data.transactions) {
    if (t.amount >= 0 || t.categoryId === TRANSFER_CATEGORY || t.date > day) continue;
    const key = nameKey(t.name) || t.creditorId?.toLowerCase();
    if (key) groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const categoryName = new Map(data.categories.map((c) => [c.id, c.name]));
  const out: Subscription[] = [];
  for (const [name, list] of groups) {
    // Ein Empfänger kann mehrere Verträge abbuchen, etwa ein Zahlungsdienst. Getrennt wird nach Größenordnung des Betrags.
    const clusters: Tx[][] = [];
    for (const t of list.toSorted((a, b) => a.amount - b.amount)) {
      const cluster = clusters.at(-1);
      if (cluster && Math.abs(t.amount - cluster.at(-1)!.amount) <= Math.abs(cluster.at(-1)!.amount) * 0.3) cluster.push(t);
      else clusters.push([t]);
    }
    for (const [index, cluster] of clusters.entries()) {
      cluster.sort((a, b) => a.date.localeCompare(b.date));
      const recent = cluster.slice(-6);
      const last = recent.at(-1)!;
      const gaps = recent.slice(1).map((t, i) => days(recent[i]!.date, t.date));
      const found = gaps.length ? DAYS.find(([, length, tolerance]) => gaps.every((g) => Math.abs(g - length) <= tolerance)) : undefined;
      if (!found) continue;
      const [rhythm, length] = found;
      const same = recent.every((t) => t.amount === last.amount);
      // Drei Abbuchungen belegen einen Rhythmus. Im Jahresrhythmus reichen zwei mit gleichem Betrag, in der Woche müssen alle gleich sein.
      if (recent.length < 3 && !(rhythm === 12 && Math.abs(recent[0]!.amount - last.amount) <= Math.abs(last.amount) * 0.1)) continue;
      if (rhythm === 'woche' && !same) continue;
      const next = addDays(last.date, Math.round(length));
      // Seit über einem halben Rhythmus ausgeblieben: gilt als beendet.
      if (days(next, day) > length / 2) continue;
      const key = `${name}|${index}`;
      const mark = data.subscriptionMarks?.[key];
      const looksLikeAbo = ABO_WORDS.test(`${last.name} ${last.purpose}`) || ABO_CATEGORIES.test(categoryName.get(last.categoryId ?? '') ?? '');
      const amount = -last.amount;
      const before = recent.slice(-4).findLast((t) => t.amount !== last.amount);
      out.push({
        key, name: last.name, amount, rhythm, perYear: amount * PER_YEAR[rhythm], perMonth: Math.round((amount * PER_YEAR[rhythm]) / 12), last: last.date, next, since: cluster[0]!.date, count: cluster.length,
        accountId: last.accountId, categoryId: last.categoryId, kind: mark ? (mark === 'abo' ? 'abo' : 'fix') : looksLikeAbo ? 'abo' : 'fix', by: mark ? 'hand' : 'erkannt',
        previousAmount: before && -before.amount,
      });
    }
  }
  return out.sort((a, b) => b.perYear - a.perYear || a.name.localeCompare(b.name));
}
