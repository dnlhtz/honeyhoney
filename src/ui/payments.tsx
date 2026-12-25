import { useState } from 'react';
import type { Frequency, Order, Payment, PaymentFields, PaymentKind, PaymentStatus, Template } from '../core/types.ts';
import { formatDate, formatIban, formatMoney, isValidIban, normalizeIban } from '../core/format.ts';
import { today } from '../core/dates.ts';
import { FREQUENCIES, fillPlaceholders, paymentProblems, paymentTotal, readPaymentText } from '../core/payments.ts';
import { api, newId, useStore } from './state.tsx';
import { AmountInput, ConfirmButton, Dialog, Field, Money } from './parts.tsx';
import { Icon, type IconName } from './icons.tsx';

const KIND_ICONS: Record<PaymentKind, IconName> = { ueberweisung: 'send', dauerauftrag: 'event_repeat', lastschrift: 'request_quote' };
const STATUS_ICONS: Record<PaymentStatus, IconName> = { entwurf: 'outbox', freigabe: 'schedule', gesendet: 'check_circle', fehler: 'error', unklar: 'help' };
const KINDS: Record<PaymentKind, string> = { ueberweisung: 'Überweisung', dauerauftrag: 'Dauerauftrag', lastschrift: 'Lastschrift' };
const STATUS: Record<PaymentStatus, string> = { entwurf: 'Bereit zum Senden', freigabe: 'Wartet auf Freigabe', gesendet: 'Gesendet', fehler: 'Abgelehnt', unklar: 'Ergebnis unklar' };

type Draft = PaymentFields & { id: string; createdAt: string };

export function Payments({ draft }: { draft?: PaymentFields }) {
  const { data, attempt, dispatch, bank } = useStore();
  const wrap = (fields: PaymentFields): Draft => ({ ...fields, id: newId(), createdAt: new Date().toISOString() });
  const [editing, setEditing] = useState<Draft | undefined>(() => draft && wrap(draft));
  const [template, setTemplate] = useState<Template>();
  const payers = data.accounts.filter((a) => a.source.kind !== 'manuell' && a.type !== 'depot');
  const names = new Map(data.accounts.map((a) => [a.id, a.name]));
  const open = data.payments.filter((p) => p.status !== 'gesendet');
  const sent = data.payments.filter((p) => p.status === 'gesendet').sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const create = (kind: PaymentKind) => setEditing(wrap({ kind, accountId: payers[0]?.id ?? '', instant: false, orders: [{ name: '', iban: '', amount: 0, purpose: '' }], ...(kind === 'dauerauftrag' ? { frequency: 'MONTHLY' as const } : {}) }));
  const fromTemplate = (t: Template) => {
    const { id: _, title: __, ...fields } = t;
    setEditing(wrap({ ...fields, orders: fields.orders.map((o) => ({ ...o, purpose: fillPlaceholders(o.purpose) })) }));
  };
  return (
    <div className="view scroll">
      <header className="head">
        <h1>Zahlungen</h1>
        <div className="row">
          {(Object.keys(KINDS) as PaymentKind[]).map((k) => <button key={k} className={k === 'ueberweisung' ? 'primary' : undefined} disabled={!payers.length} onClick={() => create(k)}><Icon name={KIND_ICONS[k]} />{KINDS[k]}</button>)}
        </div>
      </header>
      {!payers.length && <p className="muted">Zum Senden brauchst du ein verbundenes Bankkonto.</p>}
      <section>
        <h2>Ausgang</h2>
        {!open.length && <p className="muted">Der Ausgang ist leer. Neue Aufträge warten hier, bis du sie sendest.</p>}
        <ul className="payments">
          {open.map((p) => (
            <li key={p.id} className={p.status}>
              <div className="who">
                <strong>{p.orders.length === 1 ? p.orders[0]!.name : `${p.orders.length} Empfänger`}</strong>
                <small>{KINDS[p.kind]}{p.instant ? ' in Echtzeit' : ''} von {names.get(p.accountId)}{p.date ? `, ${p.kind === 'dauerauftrag' ? `${FREQUENCIES[p.frequency!]} ab` : 'am'} ${formatDate(p.date)}` : ''}</small>
                {(p.status !== 'entwurf' || p.message) && <small className="state">{p.status !== 'entwurf' && <Icon name={STATUS_ICONS[p.status]} />}{p.status !== 'entwurf' && `${STATUS[p.status]}. `}{p.message}</small>}
              </div>
              <Money cents={paymentTotal(p)} />
              <div className="row">
                {(p.status === 'entwurf' || p.status === 'fehler') && (
                  <>
                    <ConfirmButton confirm="Wirklich löschen" onConfirm={() => void attempt(() => dispatch({ type: 'payment/delete', id: p.id }))}><Icon name="delete" />Löschen</ConfirmButton>
                    <button onClick={() => setEditing(p)}><Icon name="edit" />Bearbeiten</button>
                    <button className="primary" disabled={!!bank.busy} onClick={() => void attempt(() => api.send(p.id))}><Icon name="send" />Senden</button>
                  </>
                )}
                {p.status === 'unklar' && (
                  <>
                    <ConfirmButton confirm="Aus der Liste entfernen" onConfirm={() => void attempt(() => dispatch({ type: 'payment/delete', id: p.id }))}><Icon name="delete" />Entfernen</ConfirmButton>
                    <button className="primary" onClick={() => void attempt(() => api.checkPayment(p.id))}><Icon name="manage_search" />Status prüfen</button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h2>Vorlagen</h2>
        {!data.templates.length && <p className="muted">Speichere einen Auftrag als Vorlage, wenn du ihn öfter brauchst.</p>}
        <ul className="payments">
          {data.templates.map((t) => (
            <li key={t.id}>
              <div className="who"><strong>{t.title}</strong><small>{t.orders.map((o) => o.name).join(', ')}</small></div>
              <Money cents={paymentTotal(t)} />
              <div className="row">
                <ConfirmButton confirm="Wirklich löschen" onConfirm={() => void attempt(() => dispatch({ type: 'template/delete', id: t.id }))}><Icon name="delete" />Löschen</ConfirmButton>
                <button onClick={() => setTemplate(t)}><Icon name="edit" />Bearbeiten</button>
                <button onClick={() => fromTemplate(t)}><Icon name="content_copy" />Verwenden</button>
              </div>
            </li>
          ))}
        </ul>
      </section>
      {sent.length > 0 && (
        <section>
          <h2>Gesendet</h2>
          <table>
            <thead><tr><th>Datum</th><th>Empfänger</th><th>Art</th><th>Stand</th><th className="num">Betrag</th></tr></thead>
            <tbody>
              {sent.map((p) => (
                <tr key={p.id}>
                  <td>{new Date(p.createdAt).toLocaleDateString('de-DE')}</td><td>{p.orders.map((o) => o.name).join(', ')}</td><td>{KINDS[p.kind]}</td>
                  <td>{p.message ?? (p.pending ? 'Von der Bank angenommen' : 'Ausgeführt')}</td>
                  <td className="num"><Money cents={paymentTotal(p)} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {editing && <PaymentDialog initial={editing} onClose={() => setEditing(undefined)} />}
      {template && <PaymentDialog template={template} initial={{ ...template, createdAt: '' }} onClose={() => setTemplate(undefined)} />}
    </div>
  );
}

function PaymentDialog({ initial, template, onClose }: { initial: Draft; template?: Template; onClose(): void }) {
  const { data, dispatch, attempt } = useStore();
  const [p, setP] = useState(initial);
  const [title, setTitle] = useState(template?.title ?? '');
  const [paste, setPaste] = useState('');
  const [tried, setTried] = useState(false);
  const payers = data.accounts.filter((a) => a.source.kind !== 'manuell' && a.type !== 'depot');
  const own = data.accounts.filter((a) => a.iban && a.id !== p.accountId);
  const problems = paymentProblems(p, data);
  const change = (i: number, next: Partial<Order>) => setP({ ...p, orders: p.orders.with(i, { ...p.orders[i]!, ...next }) });
  const normalized = (): PaymentFields => {
    const { kind, accountId, instant, date, endDate, frequency, creditorId, debitType, sequence } = p;
    return { kind, accountId, instant, date, endDate, frequency, creditorId, debitType, sequence, orders: p.orders.map((o) => ({ ...o, name: o.name.trim(), iban: normalizeIban(o.iban) })) };
  };

  const save = (send: boolean) => {
    setTried(true);
    if (problems.length) return;
    const payment: Payment = { ...normalized(), id: p.id, createdAt: p.createdAt, status: 'entwurf' };
    void attempt(() => dispatch({ type: 'payment/save', payment })).then((ok) => {
      if (!ok) return;
      onClose();
      if (send) void attempt(() => api.send(payment.id));
    });
  };
  const saveTemplate = () => void attempt(() => dispatch({ type: 'template/save', template: { ...normalized(), id: template?.id ?? newId(), title: title.trim() } }), 'Vorlage gespeichert').then((ok) => ok && template && onClose());

  const readPaste = (text: string) => {
    setPaste(text);
    const found = readPaymentText(text);
    if (found.iban || found.amount) {
      change(p.orders.length - 1, found);
      setPaste('');
    }
  };
  const payee = p.kind === 'lastschrift' ? 'Zahler' : 'Empfänger';
  return (
    <Dialog title={template ? 'Vorlage bearbeiten' : KINDS[p.kind]} onClose={onClose} wide>
      <Field label={p.kind === 'lastschrift' ? 'Gutschrift auf' : 'Von Konto'}>
        <select value={p.accountId} onChange={(e) => setP({ ...p, accountId: e.target.value })}>
          <option value="" disabled>Auswählen</option>
          {payers.map((a) => <option key={a.id} value={a.id}>{a.name}, {a.bankName} ({formatMoney(a.balance, a.currency)})</option>)}
        </select>
      </Field>
      {p.kind === 'ueberweisung' && (
        <Field label="Aus Rechnung oder Girocode übernehmen">
          <textarea rows={1} value={paste} placeholder="Text hier einfügen, IBAN und Betrag werden erkannt" onChange={(e) => readPaste(e.target.value)} />
        </Field>
      )}
      {p.orders.map((o, i) => (
        <fieldset key={i} className="order">
          <legend>{p.orders.length > 1 ? `${payee} ${i + 1}` : payee}</legend>
          <div className="grid">
            <Field label="Name"><input value={o.name} maxLength={70} onChange={(e) => change(i, { name: e.target.value })} /></Field>
            <Field label="Betrag"><AmountInput value={o.amount || undefined} onChange={(c) => change(i, { amount: c ?? 0 })} /></Field>
            <Field label="IBAN" hint={o.iban && !isValidIban(o.iban) ? 'Noch keine gültige IBAN' : undefined}>
              <input value={o.iban} list="own-ibans" spellCheck={false} onChange={(e) => {
                const account = own.find((a) => a.iban === normalizeIban(e.target.value));
                change(i, { iban: e.target.value, ...(account && !o.name ? { name: account.holder ?? account.name } : {}) });
              }} onBlur={() => change(i, { iban: formatIban(normalizeIban(o.iban)) })} />
            </Field>
            <Field label="Referenz (freiwillig)"><input value={o.endToEndId ?? ''} maxLength={35} onChange={(e) => change(i, { endToEndId: e.target.value || undefined })} /></Field>
            <div className="full">
              <Field label="Verwendungszweck" hint={template ? 'Platzhalter: {monat}, {monat-1}, {quartal}, {jahr}, {datum}' : `${o.purpose.length} von 140 Zeichen`}>
                <input value={o.purpose} maxLength={140} onChange={(e) => change(i, { purpose: e.target.value })} />
              </Field>
            </div>
            {p.kind === 'lastschrift' && (
              <>
                <Field label="Mandatsreferenz"><input value={o.mandateId ?? ''} maxLength={35} onChange={(e) => change(i, { mandateId: e.target.value })} /></Field>
                <Field label="Mandat vom"><input type="date" value={o.mandateDate ?? ''} onChange={(e) => change(i, { mandateDate: e.target.value || undefined })} /></Field>
              </>
            )}
          </div>
          {p.orders.length > 1 && <button className="link" onClick={() => setP({ ...p, orders: p.orders.toSpliced(i, 1) })}>{payee} entfernen</button>}
        </fieldset>
      ))}
      <datalist id="own-ibans">{own.map((a) => <option key={a.id} value={formatIban(a.iban!)}>{a.name}</option>)}</datalist>
      {p.kind !== 'dauerauftrag' && <button onClick={() => setP({ ...p, orders: [...p.orders, { name: '', iban: '', amount: 0, purpose: '' }] })}>Weiteren {payee} hinzufügen</button>}
      <div className="grid">
        {p.kind === 'ueberweisung' && <label className="check"><input type="checkbox" checked={p.instant} onChange={(e) => setP({ ...p, instant: e.target.checked, date: e.target.checked ? undefined : p.date })} /> In Echtzeit</label>}
        {!template && (
          <Field label={p.kind === 'dauerauftrag' ? 'Zum ersten Mal am' : p.kind === 'lastschrift' ? 'Einziehen am' : 'Ausführen am (leer: sofort)'}>
            <input type="date" min={today()} disabled={p.instant} value={p.date ?? ''} onChange={(e) => setP({ ...p, date: e.target.value || undefined })} />
          </Field>
        )}
        {p.kind === 'dauerauftrag' && (
          <>
            <Field label="Wie oft"><select value={p.frequency} onChange={(e) => setP({ ...p, frequency: e.target.value as Frequency })}>{Object.entries(FREQUENCIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
            <Field label="Endet am (freiwillig)"><input type="date" value={p.endDate ?? ''} onChange={(e) => setP({ ...p, endDate: e.target.value || undefined })} /></Field>
          </>
        )}
        {p.kind === 'lastschrift' && (
          <>
            <Field label="Gläubiger-ID"><input value={p.creditorId ?? ''} onChange={(e) => setP({ ...p, creditorId: e.target.value })} /></Field>
            <Field label="Verfahren"><select value={p.debitType ?? 'BASIC'} onChange={(e) => setP({ ...p, debitType: e.target.value as 'BASIC' | 'B2B' })}><option value="BASIC">Basislastschrift</option><option value="B2B">Firmenlastschrift</option></select></Field>
            <Field label="Folge"><select value={p.sequence ?? 'OOFF'} onChange={(e) => setP({ ...p, sequence: e.target.value as NonNullable<PaymentFields['sequence']> })}><option value="OOFF">Einmalig</option><option value="FRST">Erste</option><option value="RCUR">Wiederkehrend</option><option value="FNAL">Letzte</option></select></Field>
          </>
        )}
      </div>
      {!template && tried && problems.length > 0 && <ul className="problem" role="alert">{problems.map((x) => <li key={x}>{x}</li>)}</ul>}
      <footer>
        <span className="template">
          <input aria-label="Name der Vorlage" placeholder="Name der Vorlage" value={title} onChange={(e) => setTitle(e.target.value)} />
          <button className={template ? 'primary' : undefined} disabled={!title.trim()} onClick={saveTemplate}>{template ? 'Vorlage speichern' : 'Als Vorlage speichern'}</button>
        </span>
        {!template && (
          <>
            <button onClick={() => save(false)}><Icon name="outbox" />In den Ausgang</button>
            <button className="primary" onClick={() => save(true)}>{formatMoney(paymentTotal(p))} senden</button>
          </>
        )}
      </footer>
    </Dialog>
  );
}
