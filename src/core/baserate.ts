import type { BaseRate } from './types.ts';

/**
 * Basiszinssatz nach § 247 BGB in Prozent, wie ihn die Deutsche Bundesbank bekannt gibt. Er kann sich zum 1. Januar und zum 1. Juli ändern.
 * Quelle: https://www.bundesbank.de/de/bundesbank/organisation/agb-und-regelungen/basiszinssatz-607820, gelesen am 25.12.2026.
 */
export const BASE_RATES: BaseRate[] = ([
  ['2002-07-01', 2.47], ['2003-01-01', 1.97], ['2003-07-01', 1.22], ['2004-01-01', 1.14], ['2004-07-01', 1.13], ['2005-01-01', 1.21], ['2005-07-01', 1.17],
  ['2006-01-01', 1.37], ['2006-07-01', 1.95], ['2007-01-01', 2.7], ['2007-07-01', 3.19], ['2008-01-01', 3.32], ['2008-07-01', 3.19], ['2009-01-01', 1.62], ['2009-07-01', 0.12],
  ['2011-07-01', 0.37], ['2012-01-01', 0.12], ['2013-01-01', -0.13], ['2013-07-01', -0.38], ['2014-01-01', -0.63], ['2014-07-01', -0.73], ['2015-01-01', -0.83], ['2016-07-01', -0.88],
  ['2023-01-01', 1.62], ['2023-07-01', 3.12], ['2024-01-01', 3.62], ['2024-07-01', 3.37], ['2025-01-01', 2.27], ['2025-07-01', 1.27], ['2026-07-01', 1.52], ['2027-01-01', 2.02],
] as const).map(([from, rate]) => ({ from, rate }));

/** Der letzte Halbjahrestermin, für den die mitgelieferte Liste geprüft ist. Danach kann ein neuer Wert fehlen. */
export const BASE_RATES_CHECKED = '2027-01-01';

/** Mitgelieferte und selbst nachgetragene Werte, nach Datum. Ein eigener Wert ersetzt den mitgelieferten zum selben Tag. */
export function baseRates(own: BaseRate[] = []): BaseRate[] {
  return [...new Map([...BASE_RATES, ...own].map((r) => [r.from, r])).values()].sort((a, b) => a.from.localeCompare(b.from));
}

export function baseRateOn(day: string, rates: BaseRate[] = BASE_RATES): number {
  return rates.findLast((r) => r.from <= day)?.rate ?? 0;
}

/** Der erste Halbjahrestermin bis zum Stichtag, zu dem noch kein Wert geprüft oder nachgetragen ist. */
export function missingBaseRate(day: string, own: BaseRate[] = []): string | undefined {
  const known = [BASE_RATES_CHECKED, ...own.map((r) => r.from)].sort().at(-1)!;
  const [year, month] = [Number(known.slice(0, 4)), Number(known.slice(5, 7))];
  const next = month < 7 ? `${year}-07-01` : `${year + 1}-01-01`;
  return next <= day ? next : undefined;
}
