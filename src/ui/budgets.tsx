import { useState } from 'react';
import type { Budget, BudgetPeriod } from '../core/types.ts';
import { formatMoney } from '../core/format.ts';
import { daysBetween, today } from '../core/dates.ts';
import { budgetState } from '../core/reports.ts';
import { newId, useStore } from './state.tsx';
import { AmountInput, CategorySelect, ConfirmButton, Dialog, Empty, Field } from './parts.tsx';
import { Icon } from './icons.tsx';

export function Budgets({ onOpen }: { onOpen(query: string): void }) {
  const { data } = useStore();
  const [editing, setEditing] = useState<Budget>();
  const now = today();
  const create = () => setEditing({ id: newId(), categoryId: '', amount: 0, period: 'monat' });
  return (
    <div className="view scroll">
      <header className="head"><h1>Budgets</h1><button onClick={create}><Icon name="add" />Budget anlegen</button></header>
      {!data.budgets.length && <Empty title="Noch kein Budget"><p>Ein Budget begrenzt, was du in einer Kategorie ausgeben willst. Unterkategorien zählen mit.</p></Empty>}
      <ul className="budgets">
        {data.budgets.map((b) => {
          const category = data.categories.find((c) => c.id === b.categoryId);
          const { spent, left, period } = budgetState(b, data, now);
          const elapsed = (daysBetween(period.from, now) + 1) / (daysBetween(period.from, period.to) + 1);
          const share = Math.max(0, spent / b.amount);
          return (
            <li key={b.id} className={left < 0 ? 'over' : undefined}>
              <div className="budget-top">
                <button className="link strong" onClick={() => onOpen(`kategorie:"${category?.name}"`)}>{category?.name}</button>
                <span className="muted">{period.label}</span>
                <button className="link" onClick={() => setEditing(b)}><Icon name="edit" />Bearbeiten</button>
              </div>
              <div className="comb" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(share * 100))} aria-label={`${category?.name}: verbraucht`}>
                <i style={{ width: `${Math.min(100, share * 100)}%` }} />
                <b style={{ left: `${elapsed * 100}%` }} title="So weit ist der Zeitraum" />
              </div>
              <p>
                {left < 0 ? <strong>{formatMoney(-left)} über dem Budget</strong> : <><strong>{formatMoney(left)}</strong> übrig</>}
                <span className="muted"> {formatMoney(spent)} von {formatMoney(b.amount)} ausgegeben{left >= 0 && share > elapsed + 0.1 ? ', schneller als der Zeitraum vergeht' : ''}</span>
              </p>
            </li>
          );
        })}
      </ul>
      {editing && <BudgetDialog budget={editing} onClose={() => setEditing(undefined)} />}
    </div>
  );
}

function BudgetDialog({ budget, onClose }: { budget: Budget; onClose(): void }) {
  const { data, dispatch, attempt } = useStore();
  const [draft, setDraft] = useState(budget);
  const exists = data.budgets.some((b) => b.id === budget.id);
  return (
    <Dialog title={exists ? 'Budget bearbeiten' : 'Budget anlegen'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void attempt(() => dispatch({ type: 'budget/save', budget: draft })).then((ok) => ok && onClose()); }}>
        <Field label="Kategorie"><CategorySelect value={draft.categoryId || undefined} empty="Auswählen" onChange={(id) => setDraft({ ...draft, categoryId: id ?? '' })} /></Field>
        <Field label="Betrag"><AmountInput value={draft.amount || undefined} onChange={(c) => setDraft({ ...draft, amount: c ?? 0 })} /></Field>
        <Field label="Zeitraum">
          <select value={draft.period} onChange={(e) => setDraft({ ...draft, period: e.target.value as BudgetPeriod })}><option value="monat">Jeden Monat</option><option value="quartal">Jedes Quartal</option><option value="jahr">Jedes Jahr</option></select>
        </Field>
        <footer>
          {exists && <ConfirmButton confirm="Wirklich löschen" onConfirm={() => void attempt(() => dispatch({ type: 'budget/delete', id: budget.id })).then((ok) => ok && onClose())}><Icon name="delete" />Löschen</ConfirmButton>}
          <button className="primary" disabled={!draft.categoryId || draft.amount <= 0}><Icon name="check" />Speichern</button>
        </footer>
      </form>
    </Dialog>
  );
}
