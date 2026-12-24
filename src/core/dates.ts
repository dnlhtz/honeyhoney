import { MONTHS } from './format.ts';

export const isoDate = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export const today = (): string => isoDate(new Date());

const local = (iso: string): Date => {
  const [y = 1970, m = 1, d = 1] = iso.split('-').map(Number);
  return new Date(y, m - 1, d, 12);
};

export function addDays(iso: string, n: number): string {
  const d = local(iso);
  d.setDate(d.getDate() + n);
  return isoDate(d);
}

export const daysBetween = (a: string, b: string): number =>
  Math.round((local(b).getTime() - local(a).getTime()) / 86_400_000);

/** Verschiebt "JJJJ-MM" um n Monate. */
export function addMonths(month: string, n: number): string {
  const [y = 1970, m = 1] = month.split('-').map(Number);
  const i = y * 12 + (m - 1) + n;
  return `${Math.floor(i / 12)}-${String((((i % 12) + 12) % 12) + 1).padStart(2, '0')}`;
}

export const monthEnd = (month: string): string => addDays(`${addMonths(month, 1)}-01`, -1);

export type PeriodKind = 'monat' | 'quartal' | 'jahr';

export interface Period {
  from: string;
  to: string;
  label: string;
}

const MONTH_COUNT: Record<PeriodKind, number> = { monat: 1, quartal: 3, jahr: 12 };

/** Der Zeitraum, in dem `day` liegt, um `offset` Zeiträume verschoben. */
export function periodAt(kind: PeriodKind, day: string, offset = 0): Period {
  const size = MONTH_COUNT[kind];
  const month = Number(day.slice(5, 7)) - 1;
  const first = `${day.slice(0, 4)}-${String(month - (month % size) + 1).padStart(2, '0')}`;
  const start = addMonths(first, offset * size);
  const y = start.slice(0, 4);
  const m = Number(start.slice(5)) - 1;
  const label = kind === 'monat' ? `${MONTHS[m]} ${y}` : kind === 'quartal' ? `${m / 3 + 1}. Quartal ${y}` : y;
  return { from: `${start}-01`, to: monthEnd(addMonths(start, size - 1)), label };
}

export function monthsIn(p: { from: string; to: string }): string[] {
  const out: string[] = [];
  for (let m = p.from.slice(0, 7); m <= p.to.slice(0, 7); m = addMonths(m, 1)) out.push(m);
  return out;
}
