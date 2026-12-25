import { useEffect, useMemo, useRef, useState } from 'react';
import type { Account, PaymentFields } from '../core/types.ts';
import { formatIban } from '../core/format.ts';
import { balanceOf } from '../core/reports.ts';
import { api, useStore } from './state.tsx';
import type { BankQuestion } from '../bank/provider.ts';
import { Dialog, Field, Money } from './parts.tsx';
import { AccountDialog, AddAccountDialog } from './accounts.tsx';
import { Transactions } from './transactions.tsx';
import { BankDepot, Portfolio } from './portfolio.tsx';
import { Reports } from './reports.tsx';
import { Budgets } from './budgets.tsx';
import { Loans } from './loans.tsx';
import { Subscriptions } from './subscriptions.tsx';
import { Payments } from './payments.tsx';
import { Categories } from './categories.tsx';
import { Statements } from './statements.tsx';
import { SettingsView } from './settings.tsx';
import { Welcome } from './welcome.tsx';
import { Icon, type IconName } from './icons.tsx';
import { Receipts } from './receipts.tsx';

export type View =
  | { page: 'umsaetze'; accountId?: string; query?: string }
  | { page: 'wertpapiere' | 'auswertung' | 'abos' | 'verliehen' | 'belege' | 'budgets' | 'kategorien' | 'dokumente' | 'einstellungen' }
  | { page: 'zahlungen'; draft?: PaymentFields };

const PAGES = [
  ['zahlungen', 'Zahlungen', 'send'], ['wertpapiere', 'Wertpapiere', 'show_chart'], ['auswertung', 'Auswertung', 'donut_small'], ['abos', 'Abos', 'subscriptions'], ['budgets', 'Budgets', 'savings'], ['verliehen', 'Verliehen', 'handshake'], ['belege', 'Belege', 'receipt_long'], ['kategorien', 'Kategorien und Regeln', 'sell'],
  ['dokumente', 'Kontoauszüge', 'description'], ['einstellungen', 'Einstellungen', 'settings'],
] as const;
const ACCOUNT_ICONS: Record<Account['type'], IconName> = { giro: 'account_balance', spar: 'savings', kreditkarte: 'credit_card', depot: 'show_chart', darlehen: 'real_estate_agent', bar: 'payments', sonstige: 'wallet' };

export function Shell() {
  const { data, dispatch, bank, attempt } = useStore();
  const [view, setView] = useState<View>({ page: 'umsaetze' });
  const [editing, setEditing] = useState<Account>();
  const [adding, setAdding] = useState(false);

  const balances = useMemo(() => new Map(data.accounts.map((a) => [a.id, balanceOf(a, data.transactions, data)])), [data.accounts, data.transactions, data.trades, data.quotes]);
  const groups = useMemo(() => [...Map.groupBy(data.accounts, (a) => a.group)], [data.accounts]);
  const total = data.accounts.reduce((s, a) => (a.inTotal && a.currency === 'EUR' ? s + balances.get(a.id)! : s), 0);
  const hasBank = data.accounts.some((a) => a.source.kind === 'bank');
  const openPayments = data.payments.filter((p) => p.status !== 'gesendet').length;
  const selected = view.page === 'umsaetze' ? data.accounts.find((a) => a.id === view.accountId) : undefined;

  const syncedOnOpen = useRef(false);
  useEffect(() => {
    if (syncedOnOpen.current) return;
    syncedOnOpen.current = true;
    if (data.settings.syncOnOpen && hasBank) void attempt(api.sync);
  }, [data.settings.syncOnOpen, hasBank, attempt]);

  return (
    <div className="shell">
      <nav className="side" aria-label="Konten und Bereiche">
        <div className="side-scroll">
          <button className={`total${view.page === 'umsaetze' && !view.accountId ? ' on' : ''}`} onClick={() => setView({ page: 'umsaetze' })}>
            <span><Icon name="account_balance_wallet" />Alle Konten</span>
            <Money cents={total} />
          </button>
          {groups.map(([group, accounts]) => (
            <section
              key={group}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => void dispatch({ type: 'account/move', id: e.dataTransfer.getData('text/plain'), group })}
            >
              <h3>{group}</h3>
              {accounts.map((a) => (
                <button
                  key={a.id}
                  className={`account${selected?.id === a.id ? ' on' : ''}`}
                  title={a.iban ? formatIban(a.iban) : a.bankName}
                  draggable
                  onDragStart={(e) => e.dataTransfer.setData('text/plain', a.id)}
                  onDrop={(e) => { e.stopPropagation(); void dispatch({ type: 'account/move', id: e.dataTransfer.getData('text/plain'), before: a.id, group }); }}
                  onClick={() => setView({ page: 'umsaetze', accountId: a.id })}
                  onDoubleClick={() => setEditing(a)}
                >
                  <span><Icon name={ACCOUNT_ICONS[a.type]} />{a.name}</span>
                  <Money cents={balances.get(a.id)!} currency={a.currency} />
                </button>
              ))}
            </section>
          ))}
          <button className="add" onClick={() => setAdding(true)}><span><Icon name="add" />Konto hinzufügen</span></button>
          <hr />
          {PAGES.map(([page, label, icon]) => (
            <button key={page} className={`page${view.page === page ? ' on' : ''}`} onClick={() => setView({ page })}>
              <span><Icon name={icon} />{label}</span>
              {page === 'zahlungen' && openPayments > 0 && <b>{openPayments}</b>}
            </button>
          ))}
        </div>
        <BankStatus canSync={hasBank} />
      </nav>
      <main>
        {bank.problems.length > 0 && (
          <div className="banner" role="alert">
            <strong><Icon name="warning" />Nicht alle Banken wurden aktualisiert.</strong>
            {bank.problems.map((p) => <span key={p}>{p}</span>)}
          </div>
        )}
        {!data.accounts.length && !['einstellungen', 'kategorien', 'wertpapiere', 'verliehen', 'belege'].includes(view.page) ? (
          <Welcome onAdd={() => setAdding(true)} onSettings={() => setView({ page: 'einstellungen' })} />
        ) : view.page === 'umsaetze' ? (
          selected?.type === 'depot' && selected.source.kind === 'bank' ? <BankDepot key={selected.id} account={selected} onEdit={() => setEditing(selected)} />
          : selected?.type === 'depot' && !data.transactions.some((t) => t.accountId === selected.id)
            ? <Portfolio key={selected.id} account={selected} onEdit={() => setEditing(selected)} onAdd={() => setAdding(true)} />
            : <Transactions key={`${view.accountId}|${view.query}`} account={selected} balance={selected ? balances.get(selected.id)! : total} initialQuery={view.query} onEdit={() => setEditing(selected)} onPay={(draft) => setView({ page: 'zahlungen', draft })} />
        ) : view.page === 'zahlungen' ? <Payments key={view.draft ? 'draft' : 'list'} draft={view.draft} />
        : view.page === 'wertpapiere' ? <Portfolio onAdd={() => setAdding(true)} />
        : view.page === 'auswertung' ? <Reports onOpen={(query) => setView({ page: 'umsaetze', query })} />
        : view.page === 'abos' ? <Subscriptions onOpen={(query) => setView({ page: 'umsaetze', query })} />
        : view.page === 'verliehen' ? <Loans onOpen={(query) => setView({ page: 'umsaetze', query })} />
        : view.page === 'belege' ? <Receipts onOpen={(query) => setView({ page: 'umsaetze', query })} />
        : view.page === 'budgets' ? <Budgets onOpen={(query) => setView({ page: 'umsaetze', query })} />
        : view.page === 'kategorien' ? <Categories />
        : view.page === 'dokumente' ? <Statements />
        : <SettingsView />}
      </main>
      {bank.question && <Question key={bank.question.title + (bank.question.text ?? '')} question={bank.question} />}
      {editing && <AccountDialog account={data.accounts.find((a) => a.id === editing.id) ?? editing} onClose={() => setEditing(undefined)} />}
      {adding && <AddAccountDialog onClose={() => setAdding(false)} onSettings={() => { setAdding(false); setView({ page: 'einstellungen' }); }} />}
    </div>
  );
}

function Question({ question }: { question: BankQuestion }) {
  const { attempt } = useStore();
  const [value, setValue] = useState(question.kind === 'entscheidung' ? '' : question.options?.[0]?.value ?? '');
  const typed = question.kind === 'pin' || question.kind === 'tan';
  return (
    <Dialog title={question.title} onClose={() => void api.cancelBank()}>
      <form onSubmit={(e) => { e.preventDefault(); if (question.kind !== 'entscheidung') void attempt(() => api.answerBank(value)); }}>
        {question.text?.split('\n').map((line, i) => <p key={i}>{line}</p>)}
        {question.image && <img className="tan-image" src={question.image} alt="Bild der Bank für die TAN" />}
        {typed && <Field label={question.kind === 'pin' ? 'PIN' : 'TAN'}><input autoFocus type={question.kind === 'pin' ? 'password' : 'text'} autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} /></Field>}
        {question.options && question.kind !== 'entscheidung' && (
          <Field label="Auswahl"><select autoFocus value={value} onChange={(e) => setValue(e.target.value)}>{question.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></Field>
        )}
        {question.kind === 'entscheidung' ? (
          <footer>
            <button type="button" className="danger" onClick={() => void attempt(() => api.answerBank(question.options![0]!.value))}>{question.options![0]!.label}</button>
            <button type="button" className="primary" autoFocus onClick={() => void attempt(() => api.answerBank(question.options![1]!.value))}>{question.options![1]!.label}</button>
          </footer>
        ) : (
          <footer>
            <button type="button" onClick={() => void api.cancelBank()}>Abbrechen</button>
            <button className="primary" disabled={typed && !value.trim()}>{question.kind === 'freigabe' ? 'Ich habe freigegeben' : 'Weiter'}</button>
          </footer>
        )}
      </form>
    </Dialog>
  );
}

const BUSY = { verbinden: 'Verbindung mit der Bank', abrufen: 'Umsätze werden abgerufen', senden: 'Auftrag wartet auf Freigabe' };

function BankStatus({ canSync }: { canSync: boolean }) {
  const { data, bank, attempt } = useStore();
  if (bank.busy) {
    return (
      <div className="sync busy" role="status">
        <strong>{BUSY[bank.busy]}</strong>
        {bank.question && <p>Die Bank wartet auf deine Antwort.</p>}
        {bank.waiting && <p>Gib den Vorgang im Browser frei. Am Ende steht dort eine Seite, die nicht lädt. Kopiere ihre Adresse aus der Adresszeile und übernimm sie hier.</p>}
        <div className="row">
          {bank.waiting && <button onClick={() => void attempt(api.finishBankPage)}><Icon name="content_paste" />Kopierte Adresse übernehmen</button>}
          {bank.waiting && <button onClick={() => void attempt(api.reopenBankPage)}><Icon name="open_in_new" />Seite erneut öffnen</button>}
          <button onClick={() => void api.cancelBank()}><Icon name="close" />Nicht mehr warten</button>
        </div>
      </div>
    );
  }
  if (!canSync) return null;
  return (
    <div className="sync">
      <button onClick={() => void attempt(api.sync, 'Umsätze abgerufen')}><Icon name="sync" />Umsätze abrufen</button>
      {data.lastSync && <small>Stand {new Date(data.lastSync).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })}</small>}
    </div>
  );
}
