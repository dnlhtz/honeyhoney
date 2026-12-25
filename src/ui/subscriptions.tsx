import { useMemo } from 'react';
import { formatDate, formatMoney, MONTHS } from '../core/format.ts';
import { today } from '../core/dates.ts';
import { findSubscriptions, RHYTHMS, type Subscription } from '../core/subscriptions.ts';
import { useStore } from './state.tsx';
import { Empty, Money } from './parts.tsx';
import { Icon } from './icons.tsx';

export function Subscriptions({ onOpen }: { onOpen(query: string): void }) {
  const { data, dispatch, attempt } = useStore();
  const now = today();
  const all = useMemo(() => findSubscriptions(data, now), [data.transactions, data.categories, data.subscriptionMarks, now]);
  const abos = all.filter((s) => s.kind === 'abo');
  const fixed = all.filter((s) => s.kind === 'fix');
  const sum = (list: Subscription[], field: 'perMonth' | 'perYear') => list.reduce((s, x) => s + x[field], 0);
  const mark = (s: Subscription, value: 'abo' | 'kein') => void attempt(() => dispatch({ type: 'subscription/mark', key: s.key, mark: value }));
  const categories = new Map(data.categories.map((c) => [c.id, c.name]));
  const accounts = new Map(data.accounts.map((a) => [a.id, a.name]));

  const table = (list: Subscription[], label: string, action: (s: Subscription) => React.ReactNode) => (
    <table className="subs" aria-label={label}>
      <thead><tr><th>Empfänger</th><th>Rhythmus</th><th>Nächste erwartet</th><th className="num">Betrag</th><th className="num">Im Jahr</th><th /></tr></thead>
      <tbody>
        {list.map((s) => (
          <tr key={s.key}>
            <td>
              <button className="link strong" onClick={() => onOpen(s.name)}>{s.name}</button>
              <small>{[categories.get(s.categoryId ?? ''), accounts.get(s.accountId), `seit ${MONTHS[Number(s.since.slice(5, 7)) - 1]} ${s.since.slice(0, 4)}`].filter(Boolean).join(', ')}</small>
              {s.previousAmount !== undefined && <small className={s.amount > s.previousAmount ? 'rise' : undefined}><Icon name={s.amount > s.previousAmount ? 'trending_up' : 'trending_down'} />{s.amount > s.previousAmount ? 'Teurer geworden' : 'Günstiger geworden'}, vorher {formatMoney(s.previousAmount)}</small>}
            </td>
            <td>{RHYTHMS[s.rhythm]}</td>
            <td>{formatDate(s.next)}</td>
            <td className="num"><Money cents={s.amount} /></td>
            <td className="num"><Money cents={s.perYear} /></td>
            <td className="num">{action(s)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <div className="view scroll">
      <header className="head"><h1>Abos</h1></header>
      {!all.length ? (
        <Empty title="Noch keine regelmäßige Abbuchung erkannt"><p>HoneyHoney erkennt ein Abo, sobald derselbe Empfänger dreimal im gleichen Rhythmus abgebucht hat. Bei jährlichen Abos reichen zwei Abbuchungen mit gleichem Betrag.</p></Empty>
      ) : (
        <>
          <p className="sentence">
            {abos.length ? <>Deine {abos.length === 1 ? 'eine Abo kostet' : `${abos.length} Abos kosten`} zusammen <b>{formatMoney(sum(abos, 'perMonth'))}</b> im Monat, das sind <b>{formatMoney(sum(abos, 'perYear'))}</b> im Jahr.</> : <>Unter deinen regelmäßigen Abbuchungen hat HoneyHoney kein Abo erkannt.</>}
          </p>
          {abos.length > 0 && (
            <section>
              <h2>Abos</h2>
              {table(abos, 'Abos', (s) => <button className="link" onClick={() => mark(s, 'kein')}><Icon name="block" />Kein Abo</button>)}
            </section>
          )}
          {fixed.length > 0 && (
            <section>
              <h2>Weitere regelmäßige Abbuchungen</h2>
              <p className="muted">Feste Kosten wie Miete, Strom oder Versicherungen, zusammen {formatMoney(sum(fixed, 'perMonth'))} im Monat. Zählt etwas davon für dich als Abo, ordne es um.</p>
              {table(fixed, 'Weitere regelmäßige Abbuchungen', (s) => <button className="link" onClick={() => mark(s, 'abo')}><Icon name="subscriptions" />Als Abo zählen</button>)}
            </section>
          )}
          <p className="muted">Erkannt wird, was im gleichen Rhythmus vom selben Empfänger abgebucht wird und zuletzt nicht ausgeblieben ist. Ein Klick auf den Namen zeigt die Umsätze dazu.</p>
        </>
      )}
    </div>
  );
}
