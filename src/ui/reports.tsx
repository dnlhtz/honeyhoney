import { useMemo, useState } from 'react';
import { formatDate, formatMoney } from '../core/format.ts';
import { addMonths, monthsIn, periodAt, today, type PeriodKind } from '../core/dates.ts';
import { balanceHistory, categorySums, monthlyFlow } from '../core/reports.ts';
import { findRecurring } from '../core/payments.ts';
import { TRANSFER_CATEGORY } from '../core/categories.ts';
import { useStore } from './state.tsx';
import { Empty, Money, seriesColor } from './parts.tsx';
import { BalanceChart, FlowChart } from './charts.tsx';
import { Stepper } from './transactions.tsx';
import { Icon } from './icons.tsx';

const RHYTHM: Record<number, string> = { 1: 'monatlich', 2: 'alle zwei Monate', 3: 'vierteljährlich', 6: 'halbjährlich', 12: 'jährlich' };

export function Reports({ onOpen }: { onOpen(query: string): void }) {
  const { data } = useStore();
  const now = today();
  const [kind, setKind] = useState<PeriodKind>('monat');
  const [offset, setOffset] = useState(0);
  const [group, setGroup] = useState('');
  const [direction, setDirection] = useState<'ausgaben' | 'einnahmen'>('ausgaben');
  const [open, setOpen] = useState<string>();

  const accounts = useMemo(() => data.accounts.filter((a) => a.currency === 'EUR' && (group ? a.group === group : a.inTotal)), [data.accounts, group]);
  const transactions = useMemo(() => {
    const ids = new Set(accounts.map((a) => a.id));
    return data.transactions.filter((t) => ids.has(t.accountId));
  }, [data.transactions, accounts]);
  const period = periodAt(kind, now, offset);
  // Ein einzelner Monat sagt wenig, darum zeigt das Balkenbild mindestens die zwölf Monate bis dahin.
  const last = period.to.slice(0, 7);
  const span = monthsIn(period).length < 12 ? { ...period, from: `${addMonths(last, -11)}-01` } : period;
  const flow = useMemo(() => monthlyFlow(transactions, data.categories, span), [transactions, data.categories, span.from, span.to]);
  const end = span.to < now ? span.to : now;
  const history = useMemo(() => balanceHistory(accounts, transactions, span.from, end, data), [accounts, transactions, span.from, end, data]);
  const sums = useMemo(() => categorySums(transactions, data.categories, period, direction), [transactions, data.categories, period.from, period.to, direction]);
  const recurring = useMemo(() => findRecurring(transactions.filter((t) => t.categoryId !== TRANSFER_CATEGORY), now), [transactions, now]);

  const inPeriod = flow.filter((f) => f.month >= period.from.slice(0, 7) && f.month <= last);
  const income = inPeriod.reduce((s, f) => s + f.income, 0);
  const spending = inPeriod.reduce((s, f) => s + f.spending, 0);
  const max = sums[0]?.amount ?? 1;
  const total = sums.reduce((s, r) => s + r.amount, 0);

  return (
    <div className="view scroll">
      <header className="head">
        <h1>Auswertung</h1>
        <div className="tools">
          <select aria-label="Konten" value={group} onChange={(e) => setGroup(e.target.value)}>
            <option value="">Alle Konten</option>
            {[...new Set(data.accounts.map((a) => a.group))].map((g) => <option key={g}>{g}</option>)}
          </select>
          <select aria-label="Zeitraum" value={kind} onChange={(e) => { setKind(e.target.value as PeriodKind); setOffset(0); }}>
            <option value="monat">Monat</option><option value="quartal">Quartal</option><option value="jahr">Jahr</option>
          </select>
          <Stepper label={period.label} onStep={(n) => setOffset(offset + n)} atEnd={offset >= 0} />
        </div>
      </header>
      <p className="sentence">
        {income || spending ? <>Im Zeitraum {period.label} kamen <b>{formatMoney(income)}</b> herein und <b>{formatMoney(spending)}</b> gingen hinaus. {income >= spending ? 'Übrig blieben' : 'Es fehlten'} <b>{formatMoney(Math.abs(income - spending))}</b>.</> : <>Im Zeitraum {period.label} gab es keine Umsätze.</>}
      </p>
      <section>
        <div className="section-head">
          <h2>{direction === 'ausgaben' ? 'Wofür' : 'Woher'}</h2>
          <select aria-label="Richtung" value={direction} onChange={(e) => setDirection(e.target.value as typeof direction)}><option value="ausgaben">Ausgaben</option><option value="einnahmen">Einnahmen</option></select>
        </div>
        {sums.length ? (
          <ul className="bars">
            {sums.map((r) => {
              const id = r.category?.id ?? 'keine';
              return (
                <li key={id}>
                  <button aria-expanded={open === id} onClick={() => setOpen(open === id ? undefined : id)}>
                    <span>{r.category?.name ?? 'Ohne Kategorie'}</span>
                    <span className="track"><i style={{ width: `${(r.amount / max) * 100}%`, background: r.category ? seriesColor(r.category.color) : 'var(--faint)' }} /></span>
                    <Money cents={r.amount} />
                    <small>{Math.round((r.amount / total) * 100)} %</small>
                  </button>
                  {open === id && (
                    <div className="children">
                      {r.children.map((c) => <div key={c.category.id}><span>{c.category.name}</span><Money cents={c.amount} /></div>)}
                      <button className="link" onClick={() => onOpen(`kategorie:"${r.category?.name ?? 'keine'}"`)}><Icon name="list" />Umsätze ansehen</button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        ) : <p className="muted">Nichts in diesem Zeitraum.</p>}
      </section>
      <section><h2>Monat für Monat</h2><FlowChart rows={flow} /></section>
      <section>
        <h2>Gesamtsaldo</h2>
        {history.length ? <BalanceChart points={history} /> : <Empty title="Kein Verlauf" />}
        {accounts.some((a) => a.type === 'depot') && <p className="muted">Depots zählen im ganzen Verlauf mit ihrem heutigen Wert.</p>}
      </section>
      <section>
        <h2>Regelmäßige Abbuchungen</h2>
        {recurring.length ? (
          <table>
            <thead><tr><th>Empfänger</th><th>Rhythmus</th><th>Nächste erwartet</th><th className="num">Betrag</th></tr></thead>
            <tbody>{recurring.map((r) => <tr key={r.name}><td>{r.name}</td><td>{RHYTHM[r.everyMonths]}</td><td>{formatDate(r.next)}</td><td className="num"><Money cents={r.amount} /></td></tr>)}</tbody>
          </table>
        ) : <p className="muted">Sobald eine Abbuchung dreimal im gleichen Rhythmus kam, steht sie hier.</p>}
      </section>
    </div>
  );
}
