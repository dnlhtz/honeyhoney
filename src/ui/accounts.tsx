import { useEffect, useState } from 'react';
import type { Account, AccountType } from '../core/types.ts';
import { formatIban, isValidIban, normalizeIban } from '../core/format.ts';
import { api, newId, useStore } from './state.tsx';
import { AmountInput, ConfirmButton, Dialog, Field } from './parts.tsx';

const TYPES: Record<AccountType, string> = {
  giro: 'Girokonto', spar: 'Sparkonto', kreditkarte: 'Kreditkarte', depot: 'Depot', darlehen: 'Darlehen', bar: 'Bargeld', sonstige: 'Sonstiges',
};

function AccountFields({ value, onChange }: { value: Account; onChange(a: Account): void }) {
  const { data } = useStore();
  const manual = value.source.kind === 'manuell';
  return (
    <>
      <Field label="Name"><input value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} /></Field>
      <Field label="Gruppe" hint="Konten derselben Gruppe stehen in der Seitenleiste zusammen.">
        <input list="groups" value={value.group} onChange={(e) => onChange({ ...value, group: e.target.value })} />
      </Field>
      <datalist id="groups">{[...new Set(data.accounts.map((a) => a.group))].map((g) => <option key={g} value={g} />)}</datalist>
      {manual && (
        <>
          <Field label="Art">
            <select value={value.type} onChange={(e) => onChange({ ...value, type: e.target.value as AccountType })}>
              {Object.entries(TYPES).filter(([k]) => k !== 'depot').map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
          </Field>
          <Field label="IBAN (freiwillig)"><input value={value.iban ?? ''} onChange={(e) => onChange({ ...value, iban: e.target.value || undefined })} /></Field>
          <Field label="Anfangssaldo" hint="Der Stand vor dem ersten Umsatz, den du einträgst oder importierst.">
            <AmountInput signed value={value.balance} onChange={(c) => onChange({ ...value, balance: c ?? 0 })} />
          </Field>
        </>
      )}
      <label className="check">
        <input type="checkbox" checked={value.inTotal} onChange={(e) => onChange({ ...value, inTotal: e.target.checked })} />
        In „Alle Konten“ mitzählen
      </label>
    </>
  );
}

const problem = (a: Account): string | undefined =>
  !a.name.trim() ? 'Der Name fehlt.' : !a.group.trim() ? 'Die Gruppe fehlt.' : a.source.kind === 'manuell' && a.iban && !isValidIban(a.iban) ? 'Die IBAN stimmt nicht.' : undefined;

export function AccountDialog({ account, onClose }: { account: Account; onClose(): void }) {
  const { data, dispatch, attempt } = useStore();
  const [draft, setDraft] = useState(account);
  const { source } = account;
  const siblings = source.kind === 'bank' ? data.accounts.filter((a) => a.source.kind === 'bank' && a.source.connectionId === source.connectionId) : [];
  const wrong = problem(draft);
  return (
    <Dialog title="Konto bearbeiten" onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        void attempt(() => dispatch({ type: 'account/save', account: { ...draft, iban: draft.iban && normalizeIban(draft.iban) } })).then((ok) => ok && onClose());
      }}>
        <AccountFields value={draft} onChange={setDraft} />
        {account.iban && source.kind !== 'manuell' && <p className="muted">{formatIban(account.iban)}, {account.bankName}</p>}
        {wrong && <p className="problem">{wrong}</p>}
        <footer>
          {source.kind === 'manuell' && (
            <ConfirmButton confirm="Konto und Umsätze löschen" onConfirm={() => void attempt(() => dispatch({ type: 'account/delete', id: account.id })).then((ok) => ok && onClose())}>Konto löschen</ConfirmButton>
          )}
          {source.kind === 'bank' && (
            <ConfirmButton confirm={`${siblings.length === 1 ? 'Dieses Konto' : `Alle ${siblings.length} Konten dieser Bank`} entfernen`} onConfirm={() => void attempt(() => api.removeConnection(account.id)).then((ok) => ok && onClose())}>Bank trennen</ConfirmButton>
          )}
          <button className="primary" disabled={!!wrong}>Speichern</button>
        </footer>
      </form>
    </Dialog>
  );
}

export function AddAccountDialog({ onClose, onSettings }: { onClose(): void; onSettings(): void }) {
  const { dispatch, attempt, bank } = useStore();
  const [ready, setReady] = useState<boolean>();
  const [draft, setDraft] = useState<Account>();
  useEffect(() => { void api.status().then((s) => setReady(!!s.finapi)); }, []);
  if (draft) {
    const wrong = problem(draft);
    return (
      <Dialog title="Konto von Hand führen" onClose={onClose}>
        <form onSubmit={(e) => {
          e.preventDefault();
          void attempt(() => dispatch({ type: 'account/save', account: { ...draft, iban: draft.iban && normalizeIban(draft.iban) } })).then((ok) => ok && onClose());
        }}>
          <AccountFields value={draft} onChange={setDraft} />
          {wrong && <p className="problem">{wrong}</p>}
          <footer><button className="primary" disabled={!!wrong}>Konto anlegen</button></footer>
        </form>
      </Dialog>
    );
  }
  return (
    <Dialog title="Konto hinzufügen" onClose={onClose}>
      <div className="choices">
        <button
          disabled={ready === undefined || !!bank.busy}
          onClick={() => {
            if (!ready) return onSettings();
            onClose();
            void attempt(api.connectBank, 'Bank verbunden');
          }}
        >
          <strong>Bank verbinden</strong>
          <span>{ready === false ? 'Dafür brauchst du zuerst einen finAPI-Zugang. Hier geht es zu den Einstellungen.' : 'Die Anmeldung öffnet sich im Browser bei finAPI. HoneyHoney sieht deine Bankdaten zum Einloggen nicht.'}</span>
        </button>
        <button onClick={() => setDraft({ id: newId(), name: 'Bargeld', bankName: '', type: 'bar', currency: 'EUR', group: 'Eigene', inTotal: true, balance: 0, source: { kind: 'manuell' } })}>
          <strong>Konto von Hand führen</strong>
          <span>Für Bargeld oder Banken ohne Zugang. Umsätze trägst du ein oder importierst sie aus einer Datei.</span>
        </button>
      </div>
    </Dialog>
  );
}
