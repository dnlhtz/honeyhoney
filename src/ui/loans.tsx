import { useState } from 'react';
import type { Loan, LoanRepayment, Tx } from '../core/types.ts';
import { formatDate, formatMoney } from '../core/format.ts';
import { today } from '../core/dates.ts';
import { loanProblems, loanRate, loanState } from '../core/loans.ts';
import { baseRateOn, baseRates, missingBaseRate } from '../core/baserate.ts';
import { newId, useStore } from './state.tsx';
import { AmountInput, ConfirmButton, Dialog, Empty, Field, Money } from './parts.tsx';
import { Icon } from './icons.tsx';

const percent = (rate: number): string => `${String(rate).replace('.', ',')} %`;
const round2 = (n: number): number => Math.round(n * 100) / 100;
const parse = (text: string): number | undefined => (text.trim() === '' ? undefined : Number(text.trim().replace(',', '.').replace('−', '-')));

export function Loans({ onOpen }: { onOpen(query: string): void }) {
  const { data, dispatch, attempt } = useStore();
  const [editing, setEditing] = useState<Loan>();
  const [repaying, setRepaying] = useState<Loan>();
  const now = today();
  const rates = baseRates(data.baseRates);
  const states = data.loans.map((loan) => ({ loan, state: loanState(loan, now, rates) }));
  const variable = data.loans.some((l) => l.interestBase);
  const open = states.filter((x) => !x.state.done);
  const done = states.filter((x) => x.state.done);
  const owed = open.reduce((s, x) => s + x.state.owed, 0);
  const people = new Set(open.map((x) => x.loan.person.trim().toLowerCase())).size;
  const txs = new Map(data.transactions.map((t) => [t.id, t]));
  const create = () => setEditing({ id: newId(), person: '', amount: 0, date: now, repayments: [] });
  const remove = (loan: Loan, id: string) => void attempt(() => dispatch({ type: 'loan/save', loan: { ...loan, repayments: loan.repayments.filter((r) => r.id !== id) } }));

  const card = ({ loan, state }: (typeof states)[number]) => {
    const total = loan.amount + state.interest;
    const late = !state.done && loan.dueDate && loan.dueDate < now;
    return (
      <li key={loan.id} className={late ? 'over' : undefined} aria-label={`Darlehen an ${loan.person}`}>
        <div className="budget-top">
          <strong>{loan.person}</strong>
          <span className="muted">{formatMoney(loan.amount)} am {formatDate(loan.date)}{loan.interestBase ? `, ${String(loan.interestRate ?? 0).replace('.', ',')} Prozentpunkte über dem Basiszinssatz, zurzeit ${percent(round2(loanRate(loan, now, rates)))} im Jahr` : loan.interestRate ? `, ${percent(loan.interestRate)} Zinsen im Jahr` : ', zinslos'}{loan.dueDate ? `, zurück bis ${formatDate(loan.dueDate)}` : ''}</span>
          <button className="link" onClick={() => setEditing(loan)}><Icon name="edit" />Bearbeiten</button>
        </div>
        <div className="comb" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round((state.repaid / total) * 100))} aria-label={`${loan.person}: zurückgezahlt`}>
          <i style={{ width: `${Math.min(100, (state.repaid / total) * 100)}%` }} />
        </div>
        <p>
          {state.done ? <strong>Vollständig zurückgezahlt</strong> : <><strong>{formatMoney(state.owed)}</strong> offen</>}
          <span className="muted"> {formatMoney(state.repaid)} zurückgezahlt{state.interest > 0 ? `, bisher ${formatMoney(state.interest)} Zinsen` : ''}{state.over > 0 ? `, ${formatMoney(state.over)} mehr als geschuldet` : ''}{late ? `, seit ${formatDate(loan.dueDate!)} überfällig` : ''}</span>
        </p>
        {loan.note && <p className="muted">{loan.note}</p>}
        {loan.repayments.length > 0 && (
          <table className="repayments">
            <tbody>
              {loan.repayments.toSorted((a, b) => b.date.localeCompare(a.date)).map((r) => {
                const tx = r.txId ? txs.get(r.txId) : undefined;
                return (
                  <tr key={r.id}>
                    <td>{formatDate(r.date)}</td>
                    <td>{r.txId ? <><Icon name="account_balance" />{tx ? <button className="link" onClick={() => onOpen(tx.name)}>Überweisung von {tx.name}</button> : 'Überweisung'}</> : <><Icon name="payments" />Bar</>}{r.note ? `, ${r.note}` : ''}</td>
                    <td className="num"><Money cents={r.amount} tone /></td>
                    <td className="num"><ConfirmButton confirm="Rückzahlung entfernen" onConfirm={() => remove(loan, r.id)}><Icon name="delete" />Entfernen</ConfirmButton></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {!state.done && <div className="row"><button onClick={() => setRepaying(loan)}><Icon name="add" />Rückzahlung eintragen</button></div>}
      </li>
    );
  };

  return (
    <div className="view scroll">
      <header className="head"><h1>Verliehen</h1><button className="primary" onClick={create}><Icon name="add" />Geld verleihen</button></header>
      {!data.loans.length ? (
        <Empty title="Noch nichts verliehen"><p>Halte hier fest, wem du Geld geliehen hast. Rückzahlungen trägst du aus eingegangenen Überweisungen oder als Bargeld ein, und die App rechnet aus, was noch offen ist.</p></Empty>
      ) : (
        <p className="sentence">
          {open.length ? <>{people === 1 ? 'Eine Person schuldet' : `${people} Personen schulden`} dir zusammen <b>{formatMoney(owed)}</b>.</> : <>Alles, was du verliehen hast, ist zurückgezahlt.</>}
        </p>
      )}
      <ul className="budgets loans">{open.map(card)}</ul>
      {done.length > 0 && <section><h2>Zurückgezahlt</h2><ul className="budgets loans">{done.map(card)}</ul></section>}
      {data.loans.length > 0 && <p className="muted">Zinsen laufen taggenau auf den offenen Betrag, ohne Zinseszins. Eine Rückzahlung tilgt zuerst die aufgelaufenen Zinsen. Verliehenes Geld zählt nicht zum Gesamtvermögen in der Seitenleiste.</p>}
      {variable && <BaseRateNote />}
      {editing && <LoanDialog loan={editing} onClose={() => setEditing(undefined)} />}
      {repaying && <RepaymentDialog loan={data.loans.find((l) => l.id === repaying.id) ?? repaying} onClose={() => setRepaying(undefined)} />}
    </div>
  );
}

/** Zeigt den Basiszinssatz und fragt nach dem neuen Wert, sobald ein Halbjahrestermin ohne geprüften Wert erreicht ist. */
function BaseRateNote() {
  const { data, dispatch, attempt } = useStore();
  const [value, setValue] = useState('');
  const now = today();
  const rates = baseRates(data.baseRates);
  const missing = missingBaseRate(now, data.baseRates);
  const upcoming = rates.find((r) => r.from > now);
  const parsed = parse(value);
  const valid = parsed !== undefined && !Number.isNaN(parsed) && parsed >= -10 && parsed <= 50;
  return (
    <section aria-label="Basiszinssatz">
      <h2>Basiszinssatz</h2>
      <p className="muted">Der Basiszinssatz nach § 247 BGB liegt nach den Angaben der Deutschen Bundesbank zurzeit bei {percent(baseRateOn(now, rates))}{upcoming ? ` und ab dem ${formatDate(upcoming.from)} bei ${percent(upcoming.rate)}` : ''}. Er kann sich zum 1. Januar und zum 1. Juli ändern.</p>
      {missing && (
        <form className="row problem" role="alert" onSubmit={(e) => { e.preventDefault(); if (valid) void attempt(() => dispatch({ type: 'baserate/save', from: missing, rate: parsed }), 'Basiszinssatz gespeichert').then((ok) => ok && setValue('')); }}>
          <label>Für die Zeit ab dem {formatDate(missing)} kennt die App noch keinen Wert und rechnet mit dem letzten weiter. Neuer Basiszinssatz in Prozent: <input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} /></label>
          <button disabled={!valid}><Icon name="check" />Speichern</button>
        </form>
      )}
      {data.baseRates.length > 0 && (
        <ul>
          {data.baseRates.map((r) => (
            <li key={r.from}>Selbst eingetragen: {percent(r.rate)} ab dem {formatDate(r.from)} <ConfirmButton confirm="Wert entfernen" onConfirm={() => void attempt(() => dispatch({ type: 'baserate/save', from: r.from }))}><Icon name="delete" />Entfernen</ConfirmButton></li>
          ))}
        </ul>
      )}
    </section>
  );
}

function LoanDialog({ loan, onClose }: { loan: Loan; onClose(): void }) {
  const { data, dispatch, attempt } = useStore();
  const [draft, setDraft] = useState(loan);
  const [kind, setKind] = useState<'ohne' | 'fest' | 'basis'>(loan.interestBase ? 'basis' : loan.interestRate ? 'fest' : 'ohne');
  const [rate, setRate] = useState(loan.interestRate === undefined ? '' : String(loan.interestRate).replace('.', ','));
  const rates = baseRates(data.baseRates);
  const [tried, setTried] = useState(false);
  const exists = data.loans.some((l) => l.id === loan.id);
  const parsed = kind === 'ohne' ? undefined : parse(rate);
  const base = kind === 'basis';
  // Null Punkte über dem Basiszinssatz sind ein gültiger Zins, ein fester Satz von null ist zinslos.
  const next: Loan = { ...draft, person: draft.person.trim(), interestRate: base ? parsed : parsed || undefined, interestBase: base || undefined, note: draft.note?.trim() || undefined };
  const problems = [
    ...loanProblems({ ...next, interestRate: parsed }),
    ...(kind !== 'ohne' && parsed === undefined ? [base ? 'Der Aufschlag fehlt.' : 'Der Zinssatz fehlt.'] : []),
    ...(parsed !== undefined && Number.isNaN(parsed) ? ['Der Zinssatz ist keine Zahl.'] : []),
  ];
  const current = baseRateOn(today(), rates);
  return (
    <Dialog title={exists ? 'Darlehen bearbeiten' : 'Geld verleihen'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); setTried(true); if (!problems.length) void attempt(() => dispatch({ type: 'loan/save', loan: next })).then((ok) => ok && onClose()); }}>
        <Field label="An wen"><input autoFocus value={draft.person} maxLength={70} onChange={(e) => setDraft({ ...draft, person: e.target.value })} /></Field>
        <div className="pair">
          <Field label="Betrag"><AmountInput value={draft.amount || undefined} onChange={(c) => setDraft({ ...draft, amount: c ?? 0 })} /></Field>
          <Field label="Verliehen am"><input type="date" value={draft.date} max={today()} onChange={(e) => setDraft({ ...draft, date: e.target.value })} /></Field>
        </div>
        <div className="pair">
          <Field label="Zinsart">
            <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
              <option value="ohne">Zinslos</option>
              <option value="fest">Fester Zinssatz</option>
              <option value="basis">Über Basiszinssatz</option>
            </select>
          </Field>
          {kind === 'fest' && <Field label="Prozent im Jahr"><input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} /></Field>}
          {kind === 'basis' && <Field label="Prozentpunkte über dem Basiszinssatz"><input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} /></Field>}
        </div>
        {kind === 'basis' && (
          <p className="muted">
            Der Basiszinssatz nach § 247 BGB liegt zurzeit bei {percent(current)}.
            {parsed !== undefined && !Number.isNaN(parsed) ? ` Das ergibt heute ${percent(round2(Math.max(0, current + parsed)))} im Jahr.` : ''} Der Zins ändert sich mit ihm, jeweils zum 1. Januar und zum 1. Juli.
          </p>
        )}
        <Field label="Zurück bis (freiwillig)"><input type="date" value={draft.dueDate ?? ''} onChange={(e) => setDraft({ ...draft, dueDate: e.target.value || undefined })} /></Field>
        <Field label="Notiz (freiwillig)"><input value={draft.note ?? ''} maxLength={200} onChange={(e) => setDraft({ ...draft, note: e.target.value })} /></Field>
        {tried && problems.length > 0 && <ul className="problem" role="alert">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
        <footer>
          {exists && <ConfirmButton confirm="Wirklich löschen" onConfirm={() => void attempt(() => dispatch({ type: 'loan/delete', id: loan.id })).then((ok) => ok && onClose())}><Icon name="delete" />Löschen</ConfirmButton>}
          <button className="primary"><Icon name="check" />Speichern</button>
        </footer>
      </form>
    </Dialog>
  );
}

function RepaymentDialog({ loan, onClose }: { loan: Loan; onClose(): void }) {
  const { data, dispatch, attempt } = useStore();
  const now = today();
  const [mode, setMode] = useState<'umsatz' | 'bar'>('umsatz');
  const [query, setQuery] = useState(loan.person.split(' ').at(-1) ?? '');
  const [picked, setPicked] = useState<Tx>();
  const [amount, setAmount] = useState<number>();
  const [date, setDate] = useState(now);
  const [note, setNote] = useState('');
  const [cashAccount, setCashAccount] = useState('');
  const state = loanState(loan, now, baseRates(data.baseRates));
  const taken = new Set(data.loans.flatMap((l) => l.repayments.map((r) => r.txId)));
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const candidates = data.transactions
    .filter((t) => t.amount > 0 && t.date >= loan.date && !taken.has(t.id) && words.every((w) => `${t.name} ${t.purpose}`.toLowerCase().includes(w)))
    .toSorted((a, b) => b.date.localeCompare(a.date)).slice(0, 30);
  const cashAccounts = data.accounts.filter((a) => a.source.kind === 'manuell' && a.type !== 'depot');
  const accounts = new Map(data.accounts.map((a) => [a.id, a.name]));
  const ready = mode === 'umsatz' ? !!picked : !!amount && amount > 0 && !!date && date >= loan.date && date <= now;

  const save = () => void attempt(async () => {
    let repayment: LoanRepayment;
    if (mode === 'umsatz') repayment = { id: newId(), date: picked!.date, amount: picked!.amount, txId: picked!.id };
    else {
      repayment = { id: newId(), date, amount: amount!, note: note.trim() || undefined };
      const account = cashAccounts.find((a) => a.id === cashAccount);
      // Auf Wunsch steht das Bargeld auch im eigenen Konto, damit dessen Stand stimmt.
      if (account) await dispatch({ type: 'tx/add', transactions: [{ id: newId(), accountId: account.id, date, valueDate: date, amount: amount!, currency: account.currency, name: loan.person, purpose: `Rückzahlung Darlehen${note.trim() ? `, ${note.trim()}` : ''}`, done: false }] });
    }
    await dispatch({ type: 'loan/save', loan: { ...loan, repayments: [...loan.repayments, repayment] } });
  }, 'Rückzahlung eingetragen').then((ok) => ok && onClose());

  return (
    <Dialog title={`Rückzahlung von ${loan.person}`} onClose={onClose} wide>
      <form onSubmit={(e) => { e.preventDefault(); if (ready) save(); }}>
        <p className="muted">Offen sind {formatMoney(state.owed)}.</p>
        <div className="row" role="radiogroup" aria-label="Art der Rückzahlung">
          <label><input type="radio" name="art" checked={mode === 'umsatz'} onChange={() => setMode('umsatz')} /> Eingegangene Überweisung</label>
          <label><input type="radio" name="art" checked={mode === 'bar'} onChange={() => setMode('bar')} /> Bar erhalten</label>
        </div>
        {mode === 'umsatz' ? (
          <>
            <Field label="Eingänge durchsuchen"><input type="search" value={query} onChange={(e) => { setQuery(e.target.value); setPicked(undefined); }} /></Field>
            {candidates.length ? (
              <ul className="plain pick" role="listbox" aria-label="Eingegangene Umsätze">
                {candidates.map((t) => (
                  <li key={t.id} role="option" aria-selected={picked?.id === t.id} onClick={() => setPicked(t)}>
                    <span>{formatDate(t.date)}</span>
                    <span className="who"><strong>{t.name}</strong><small>{[t.purpose, accounts.get(t.accountId)].filter(Boolean).join(', ')}</small></span>
                    <Money cents={t.amount} tone />
                  </li>
                ))}
              </ul>
            ) : <p className="muted">Kein passender Eingang seit dem {formatDate(loan.date)}. Ändere die Suche, rufe neue Umsätze ab oder trage die Rückzahlung als Bargeld ein.</p>}
          </>
        ) : (
          <>
            <div className="pair">
              <Field label="Betrag"><AmountInput autoFocus value={amount} onChange={setAmount} /></Field>
              <Field label="Erhalten am"><input type="date" value={date} min={loan.date} max={now} onChange={(e) => setDate(e.target.value)} /></Field>
            </div>
            <Field label="Notiz (freiwillig)"><input value={note} maxLength={120} onChange={(e) => setNote(e.target.value)} /></Field>
            {cashAccounts.length > 0 && (
              <Field label="Auch als Eingang buchen in" hint="Damit der Stand deines Bargeldkontos stimmt.">
                <select value={cashAccount} onChange={(e) => setCashAccount(e.target.value)}><option value="">Nirgends, nur hier festhalten</option>{cashAccounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
              </Field>
            )}
          </>
        )}
        <footer>
          <button type="button" onClick={onClose}>Abbrechen</button>
          <button className="primary" disabled={!ready}><Icon name="check" />Rückzahlung eintragen</button>
        </footer>
      </form>
    </Dialog>
  );
}
