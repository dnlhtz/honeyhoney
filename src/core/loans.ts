import type { BaseRate, Loan } from './types.ts';
import { daysBetween, today } from './dates.ts';
import { BASE_RATES, baseRateOn } from './baserate.ts';

export interface LoanState {
  /** Alle Rückzahlungen bis zum Stichtag. */
  repaid: number;
  /** Bis zum Stichtag aufgelaufene Zinsen, bezahlte eingeschlossen. */
  interest: number;
  /** Noch offen: Rest des verliehenen Betrags plus unbezahlte Zinsen. Nie unter null. */
  owed: number;
  /** Was über die Schuld hinaus zurückkam. */
  over: number;
  done: boolean;
}

/** Der Zinssatz eines Darlehens an einem Tag in Prozent im Jahr. Ein Zins über dem Basiszinssatz fällt nie unter null. */
export function loanRate(loan: Pick<Loan, 'interestRate' | 'interestBase'>, day: string, rates: BaseRate[] = BASE_RATES): number {
  if (loan.interestRate === undefined) return 0;
  return loan.interestBase ? Math.max(0, baseRateOn(day, rates) + loan.interestRate) : loan.interestRate;
}

/**
 * Stand eines verliehenen Betrags. Zinsen laufen einfach und taggenau (Jahr mit 365 Tagen) auf den offenen Betrag, ohne Zinseszins.
 * Eine Rückzahlung tilgt zuerst aufgelaufene Zinsen, dann den Betrag. Bei einem Zins über dem Basiszinssatz gilt für jeden Tag der Satz dieses Tages.
 */
export function loanState(loan: Loan, day = today(), rates: BaseRate[] = BASE_RATES): LoanState {
  let principal = loan.amount;
  let unpaidInterest = 0;
  let interest = 0;
  let repaid = 0;
  let at = loan.date;
  const changes = loan.interestBase ? rates.map((r) => r.from) : [];
  const accrue = (until: string) => {
    // Der Zeitraum wird an jedem Tag geteilt, an dem sich der Basiszinssatz ändert.
    for (const end of [...changes.filter((c) => c > at && c < until), until]) {
      const days = Math.max(0, daysBetween(at, end));
      const added = Math.max(0, principal) * (loanRate(loan, at, rates) / 100 / 365) * days;
      unpaidInterest += added;
      interest += added;
      if (end > at) at = end;
    }
  };
  for (const r of loan.repayments.toSorted((a, b) => a.date.localeCompare(b.date))) {
    if (r.date > day) continue;
    accrue(r.date);
    repaid += r.amount;
    const toInterest = Math.min(unpaidInterest, r.amount);
    unpaidInterest -= toInterest;
    principal -= r.amount - toInterest;
  }
  accrue(day);
  const open = Math.round(principal + unpaidInterest);
  return { repaid, interest: Math.round(interest), owed: Math.max(0, open), over: Math.max(0, -open), done: open <= 0 };
}

export function loanProblems(loan: Pick<Loan, 'person' | 'amount' | 'date' | 'interestRate' | 'interestBase' | 'dueDate'>): string[] {
  const out: string[] = [];
  if (!loan.person.trim()) out.push('Der Name fehlt.');
  if (!Number.isInteger(loan.amount) || loan.amount <= 0) out.push('Der Betrag muss größer als null sein.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(loan.date)) out.push('Das Datum fehlt.');
  if (loan.interestRate !== undefined && !(loan.interestRate >= 0 && loan.interestRate <= 100)) out.push(loan.interestBase ? 'Der Aufschlag liegt zwischen 0 und 100 Prozentpunkten.' : 'Der Zinssatz liegt zwischen 0 und 100 Prozent.');
  if (loan.dueDate && loan.dueDate < loan.date) out.push('Die Rückzahlung kann nicht vor dem Verleihen fällig sein.');
  return out;
}
