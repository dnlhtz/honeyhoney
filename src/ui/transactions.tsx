import { useDeferredValue, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { Account, PaymentFields, Rule, Split, Tx } from '../core/types.ts';
import { formatDate, formatIban, formatMoney } from '../core/format.ts';
import { addDays, periodAt, today, type PeriodKind } from '../core/dates.ts';
import { search } from '../core/search.ts';
import { paymentFromTx } from '../core/payments.ts';
import { decodeText, importText, withoutKnown } from '../core/import.ts';
import { EXPORT_FORMATS, exportTransactions, type ExportFormat } from '../core/export.ts';
import { api, newId, useStore } from './state.tsx';
import { AmountInput, CategoryName, CategorySelect, ConfirmButton, Dialog, Empty, Field, Money } from './parts.tsx';
import { RuleDialog } from './categories.tsx';
import { Icon } from './icons.tsx';
import { sourceOf } from './receipts.tsx';

type Range = 'alles' | PeriodKind;

interface Props {
  account?: Account;
  balance: number;
  initialQuery?: string;
  onEdit(): void;
  onPay(draft: PaymentFields): void;
}

export function Transactions({ account, balance, initialQuery = '', onEdit, onPay }: Props) {
  const { data, attempt, dispatch } = useStore();
  const [query, setQuery] = useState(initialQuery);
  const [range, setRange] = useState<Range>('alles');
  const [offset, setOffset] = useState(0);
  const [day, setDay] = useState<string>();
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Tx>();
  const anchor = useRef<string>(undefined);
  const deferred = useDeferredValue(query);
  const now = today();

  const inAccount = useMemo(
    () => data.transactions.filter((t) => !account || t.accountId === account.id).sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id, 'de', { numeric: true })),
    [data.transactions, account],
  );
  const period = range === 'alles' ? undefined : periodAt(range, now, offset);
  const { from, to } = period ?? { from: '', to: '9999' };
  const inPeriod = useMemo(() => {
    const test = search(deferred, data);
    return inAccount.filter((t) => t.date >= from && t.date <= to && test(t));
  }, [inAccount, deferred, data, from, to]);
  const shown = useMemo(() => (day ? inPeriod.filter((t) => t.date === day) : inPeriod), [inPeriod, day]);
  const filtered = shown.length !== inAccount.length;
  const sum = shown.reduce((s, t) => s + t.amount, 0);
  const selected = shown.filter((t) => selection.has(t.id));

  // ⌘A oder Strg+A wählt alles, was gerade in der Liste steht, auch aus dem Suchfeld heraus. In anderen Eingabefeldern markiert es wie gewohnt den Text.
  const shownIds = useRef(shown);
  shownIds.current = shown;
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'a' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      const typing = target?.closest('input, textarea, select, [contenteditable]');
      if (document.querySelector('dialog[open]') || (typing && !(typing instanceof HTMLInputElement && typing.type === 'search'))) return;
      e.preventDefault();
      setSelection(new Set(shownIds.current.map((t) => t.id)));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const pick = (tx: Tx, e: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }) => {
    if (e.shiftKey && anchor.current) {
      const a = shown.findIndex((t) => t.id === anchor.current);
      const b = shown.indexOf(tx);
      if (a >= 0) return setSelection(new Set(shown.slice(Math.min(a, b), Math.max(a, b) + 1).map((t) => t.id)));
    }
    anchor.current = tx.id;
    if (e.metaKey || e.ctrlKey) {
      const next = new Set(selection);
      if (!next.delete(tx.id)) next.add(tx.id);
      return setSelection(next);
    }
    setSelection(new Set([tx.id]));
  };

  const importFile = async (file: File) => {
    const parsed = importText(decodeText(new Uint8Array(await file.arrayBuffer())));
    const fresh = withoutKnown(parsed.transactions, data.transactions.filter((t) => t.accountId === account!.id));
    if (!fresh.length) throw new Error('Alle Umsätze aus der Datei sind schon da.');
    await dispatch({ type: 'tx/add', transactions: fresh.map((t) => ({ ...t, id: newId(), accountId: account!.id, done: false })) });
    return `${fresh.length} Umsätze aus ${parsed.format} importiert`;
  };
  const fileInput = useRef<HTMLInputElement>(null);

  const doExport = (format: ExportFormat) => attempt(async () => {
    const source = selected.length > 1 ? selected : shown;
    // Ein Endsaldo ist nur ehrlich, wenn die Auswahl lückenlos bis heute reicht.
    const complete = !query && !day && selected.length <= 1 && to >= now;
    const closing = complete && account ? new Map([[account.id, balance]]) : undefined;
    const bytes = exportTransactions(format, { transactions: source, accounts: data.accounts, categories: data.categories, closing });
    return api.saveFile(`${account?.name ?? 'Umsätze'} ${period?.label ?? now}.${EXPORT_FORMATS[format].extension}`, bytes);
  }, 'Datei gesichert');

  const isManual = account?.source.kind === 'manuell';
  return (
    <div className="ledger">
      <div className="view">
        <header className="head">
          <div>
            <h1>{account?.name ?? 'Alle Konten'}</h1>
            {account && <button className="link" onClick={onEdit}><Icon name="edit" />Konto bearbeiten</button>}
          </div>
          <strong className="balance"><Money cents={balance} currency={account?.currency} /></strong>
        </header>
        <DayRibbon transactions={inPeriod} end={to < now ? to : now} selected={day} onSelect={setDay} />
        <div className="tools">
          <input type="search" aria-label="Umsätze durchsuchen" placeholder="Suchen, z. B. Miete >500 kategorie:wohnen" value={query} onChange={(e) => setQuery(e.target.value)} />
          <select aria-label="Zeitraum" value={range} onChange={(e) => { setRange(e.target.value as Range); setOffset(0); setDay(undefined); }}>
            <option value="alles">Gesamte Zeit</option><option value="monat">Monat</option><option value="quartal">Quartal</option><option value="jahr">Jahr</option>
          </select>
          {period && <Stepper label={period.label} onStep={(n) => { setOffset(offset + n); setDay(undefined); }} atEnd={offset >= 0} />}
          <span className="grow" />
          {isManual && <button onClick={() => setEditing({ id: newId(), accountId: account.id, date: now, valueDate: now, amount: 0, currency: account.currency, name: '', purpose: '', done: false })}><Icon name="add" />Umsatz eintragen</button>}
          {account && account.source.kind !== 'demo' && (
            <>
              <button onClick={() => fileInput.current?.click()}><Icon name="upload" />Importieren</button>
              <input ref={fileInput} type="file" hidden data-testid="import" accept=".csv,.xml,.sta,.mt940,.940,.txt,.ofx,.qfx,.qif" onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void importFile(file).then((message) => attempt(async () => {}, message), (error) => attempt(() => Promise.reject(error)));
              }} />
            </>
          )}
          <select aria-label="Exportieren" value="" disabled={!shown.length} onChange={(e) => void doExport(e.target.value as ExportFormat)}>
            <option value="" disabled>Exportieren</option>
            {Object.entries(EXPORT_FORMATS).map(([key, f]) => <option key={key} value={key}>{f.label}</option>)}
          </select>
        </div>
        {(filtered || day) && shown.length > 0 && (
          <p className="found">
            {shown.length} Umsätze, zusammen <Money cents={sum} />
            <button className="link" onClick={() => setSelection(new Set(shown.map((t) => t.id)))}>Alle auswählen ({navigator.platform.startsWith('Mac') ? '⌘A' : 'Strg+A'})</button>
            {day && <button className="link" onClick={() => setDay(undefined)}>{formatDate(day)} aufheben</button>}
          </p>
        )}
        {shown.length ? <List rows={shown} selection={selection} onPick={pick} accounts={account ? undefined : data.accounts} />
          : inAccount.length ? <Empty title="Nichts gefunden"><p>Zu dieser Suche und diesem Zeitraum gibt es keine Umsätze.</p><button onClick={() => { setQuery(''); setRange('alles'); setDay(undefined); }}><Icon name="filter_alt_off" />Filter zurücksetzen</button></Empty>
          : <Empty title="Noch keine Umsätze">{isManual && <p>Trage den ersten Umsatz ein oder importiere eine Datei deiner Bank.</p>}</Empty>}
      </div>
      {selected.length === 1 && <Inspector key={selected[0]!.id} tx={selected[0]!} onPay={onPay} onEdit={() => setEditing(selected[0])} onClose={() => setSelection(new Set())} />}
      {selected.length > 1 && <Many transactions={selected} onClose={() => setSelection(new Set())} />}
      {editing && <TxDialog tx={editing} onClose={() => setEditing(undefined)} />}
    </div>
  );
}

export function Stepper({ label, onStep, atEnd }: { label: string; onStep(by: -1 | 1): void; atEnd: boolean }) {
  return (
    <span className="stepper">
      <button onClick={() => onStep(-1)} aria-label="Zeitraum zurück">‹</button>
      <span>{label}</span>
      <button onClick={() => onStep(1)} disabled={atEnd} aria-label="Zeitraum vor">›</button>
    </span>
  );
}

/** Die letzten 90 Tage der Auswahl: oben Eingänge, unten Ausgänge. Ein Klick zeigt nur diesen Tag. */
function DayRibbon({ transactions, end, selected, onSelect }: { transactions: Tx[]; end: string; selected?: string; onSelect(day?: string): void }) {
  const [hover, setHover] = useState<string>();
  const days = useMemo(() => {
    const sums = new Map<string, { plus: number; minus: number }>();
    for (let i = 89; i >= 0; i--) sums.set(addDays(end, -i), { plus: 0, minus: 0 });
    for (const t of transactions) {
      const d = sums.get(t.date);
      if (d) d[t.amount > 0 ? 'plus' : 'minus'] += Math.abs(t.amount);
    }
    return [...sums];
  }, [transactions, end]);
  const max = Math.max(...days.flatMap(([, d]) => [d.plus, d.minus]));
  if (!max) return null;
  // Wurzel statt linear: Neben Gehalt und Miete bleiben auch kleine Tage sichtbar.
  const height = (v: number) => (v ? Math.max(2, Math.sqrt(v / max) * 30) : 0);
  const focus = hover ?? selected;
  const info = days.find(([d]) => d === focus);
  return (
    <div className="ribbon">
      <svg viewBox="0 0 900 78" preserveAspectRatio="none" onMouseLeave={() => setHover(undefined)} role="img" aria-label="Eingänge und Ausgänge der letzten 90 Tage">
        {days.map(([date, d], i) => (
          <g key={date} className={selected === date ? 'on' : undefined} onMouseEnter={() => setHover(date)} onClick={() => onSelect(selected === date ? undefined : date)}>
            <rect className="hit" x={i * 10} y="0" width="10" height="78" />
            <rect className="plus" x={i * 10 + 1.5} width="7" y={32 - height(d.plus)} height={height(d.plus)} />
            <rect className="minus" x={i * 10 + 1.5} width="7" y="34" height={height(d.minus)} />
            {date.endsWith('-01') && <rect className="tick" x={i * 10} y="66" width="1" height="12" />}
          </g>
        ))}
      </svg>
      <p>
        {info ? <><b>{formatDate(info[0])}</b> Eingang {formatMoney(info[1].plus)}, Ausgang {formatMoney(info[1].minus)}</> : <>Tag für Tag, {formatDate(days[0]![0])} bis {formatDate(end)}. Klick auf einen Tag zeigt seine Umsätze.</>}
      </p>
    </div>
  );
}

const ROW = 54;
const DAY = 32;

/** Zeichnet nur, was sichtbar ist, damit auch viele Jahre flüssig bleiben. */
function List({ rows, selection, onPick, accounts }: { rows: Tx[]; selection: Set<string>; onPick(tx: Tx, e: MouseEvent | KeyboardEvent): void; accounts?: Account[] }) {
  const { data, dispatch, attempt } = useStore();
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 800 });
  const categories = useMemo(() => new Map(data.categories.map((c) => [c.id, c])), [data.categories]);
  const names = useMemo(() => accounts && new Map(accounts.map((a) => [a.id, a.name])), [accounts]);
  const items = useMemo(() => {
    const out: { y: number; day?: string; tx?: Tx }[] = [];
    let y = 0;
    rows.forEach((tx, i) => {
      if (tx.date !== rows[i - 1]?.date) { out.push({ y, day: tx.date }); y += DAY; }
      out.push({ y, tx });
      y += ROW;
    });
    return { out, height: y };
  }, [rows]);
  useEffect(() => {
    const el = box.current!;
    const measure = () => setView({ top: el.scrollTop, height: el.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const onKey = (e: KeyboardEvent) => {
    const current = rows.findIndex((t) => selection.has(t.id));
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = rows[Math.max(0, Math.min(rows.length - 1, current + (e.key === 'ArrowDown' ? 1 : -1)))]!;
      onPick(next, { metaKey: false, ctrlKey: false, shiftKey: false } as KeyboardEvent);
      const y = items.out.find((i) => i.tx === next)!.y;
      const el = box.current!;
      if (y < el.scrollTop + DAY) el.scrollTop = y - DAY;
      else if (y + ROW > el.scrollTop + el.clientHeight) el.scrollTop = y + ROW - el.clientHeight;
    }
    if (e.key === ' ' && current >= 0) {
      e.preventDefault();
      void attempt(() => dispatch({ type: 'tx/edit', ids: [...selection], changes: { done: !rows[current]!.done } }));
    }
  };
  const [over, setOver] = useState<string>();
  const receipts = useMemo(() => {
    const count = new Map<string, number>();
    for (const r of data.receipts) count.set(r.txId, (count.get(r.txId) ?? 0) + 1);
    return count;
  }, [data.receipts]);
  const attach = (tx: Tx, files: File[]) => void attempt(async () => {
    for (const file of files) await api.attachReceipt(tx.id, await sourceOf(file));
  }, files.length === 1 ? `Beleg an ${tx.name || 'den Umsatz'} gehängt` : `${files.length} Belege an ${tx.name || 'den Umsatz'} gehängt`);
  const visible = items.out.filter((i) => i.y > view.top - 200 && i.y < view.top + view.height + 200);
  return (
    <div className="list" ref={box} tabIndex={0} role="listbox" aria-multiselectable aria-label="Umsätze" onKeyDown={onKey} onScroll={(e) => setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}>
      <div style={{ height: items.height }}>
        {visible.map(({ y, day, tx }) => (tx ? (
          <div
            key={tx.id} role="option" aria-selected={selection.has(tx.id)} className={`tx${over === tx.id ? ' drop' : ''}`} style={{ top: y }} onClick={(e) => onPick(tx, e)}
            onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setOver(tx.id); } }}
            onDragLeave={() => setOver((id) => (id === tx.id ? undefined : id))}
            onDrop={(e) => { e.preventDefault(); setOver(undefined); attach(tx, [...e.dataTransfer.files]); }}
          >
            <button
              tabIndex={-1} className={`tick${tx.done ? ' on' : ''}`} aria-label={tx.done ? 'Als offen markieren' : 'Als erledigt markieren'}
              onClick={(e) => { e.stopPropagation(); void attempt(() => dispatch({ type: 'tx/edit', ids: [tx.id], changes: { done: !tx.done } })); }}
            />
            <div className="who"><strong>{tx.name || tx.bookingText || 'Ohne Namen'}{receipts.has(tx.id) && <span className="clip" title={`${receipts.get(tx.id)} ${receipts.get(tx.id) === 1 ? 'Beleg' : 'Belege'}`}><Icon name="attach_file" /><span className="sr">{receipts.get(tx.id) === 1 ? 'Ein Beleg' : `${receipts.get(tx.id)} Belege`}</span></span>}</strong><small>{tx.note ? `${tx.note}, ` : ''}{tx.purpose}</small></div>
            {tx.splits?.length ? <span className="muted">Aufgeteilt in {tx.splits.length}</span> : <CategoryName id={tx.categoryId} categories={categories} />}
            <div className="sum"><Money cents={tx.amount} currency={tx.currency} tone />{names && <small>{names.get(tx.accountId)}</small>}</div>
          </div>
        ) : (
          <div key={day} className="day" style={{ top: y }}>{new Date(`${day}T12:00`).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</div>
        )))}
      </div>
    </div>
  );
}

function Inspector({ tx, onPay, onEdit, onClose }: { tx: Tx; onPay(draft: PaymentFields): void; onEdit(): void; onClose(): void }) {
  const { data, dispatch, attempt } = useStore();
  const [note, setNote] = useState(tx.note ?? '');
  const [rule, setRule] = useState<Rule>();
  const [splitting, setSplitting] = useState(false);
  const account = data.accounts.find((a) => a.id === tx.accountId)!;
  const mine = data.receipts.filter((r) => r.txId === tx.id);
  const categories = new Map(data.categories.map((c) => [c.id, c]));
  const details = ([
    ['Konto', account.name], ['Buchung', formatDate(tx.date)], ['Wertstellung', tx.valueDate !== tx.date && formatDate(tx.valueDate)],
    ['IBAN', tx.iban && formatIban(tx.iban)], ['BIC', tx.bic], ['Art', tx.bookingText], ['Mandat', tx.mandateId], ['Gläubiger-ID', tx.creditorId], ['Referenz', tx.endToEndId],
  ] as const).filter(([, v]) => v);
  return (
    <aside className="inspector" aria-label="Umsatz im Detail">
      <button className="quiet close" onClick={onClose} aria-label="Details schließen"><Icon name="close" /></button>
      <h2>{tx.name || 'Ohne Namen'}</h2>
      <p className="figure"><Money cents={tx.amount} currency={tx.currency} tone /></p>
      <p className="purpose">{tx.purpose}</p>
      {tx.splits?.length ? (
        <div className="splits">
          {tx.splits.map((s) => <div key={s.id}><CategoryName id={s.categoryId} categories={categories} /><Money cents={s.amount} currency={tx.currency} />{s.note && <small>{s.note}</small>}</div>)}
          <button onClick={() => setSplitting(true)}><Icon name="edit" />Aufteilung ändern</button>
        </div>
      ) : (
        <>
          <Field label="Kategorie" hint={tx.categoryBy === 'hand' ? <button className="link" onClick={() => void attempt(() => dispatch({ type: 'tx/auto', ids: [tx.id] }))}><Icon name="sync" />Wieder automatisch zuordnen</button> : tx.categoryBy === 'regel' ? 'Automatisch zugeordnet' : undefined}>
            <CategorySelect value={tx.categoryId} onChange={(categoryId) => void attempt(() => dispatch({ type: 'tx/category', ids: [tx.id], categoryId }))} />
          </Field>
          <div className="row">
            <button onClick={() => setSplitting(true)}><Icon name="call_split" />Aufteilen</button>
            <button onClick={() => setRule({ id: newId(), categoryId: tx.categoryId ?? data.categories[0]?.id ?? '', mode: 'alle', conditions: [{ field: tx.name ? 'name' : 'zweck', op: 'enthaelt', value: tx.name || tx.purpose.slice(0, 40) }] })}><Icon name="rule" />Regel daraus machen</button>
          </div>
        </>
      )}
      <Field label="Notiz">
        <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} onBlur={() => { if (note !== (tx.note ?? '')) void attempt(() => dispatch({ type: 'tx/edit', ids: [tx.id], changes: { note: note || undefined } })); }} />
      </Field>
      <div className="field">
        <span className="label">Belege</span>
        {mine.length > 0 && (
          <ul className="plain attached" aria-label="Belege zu diesem Umsatz">
            {mine.map((r) => (
              <li key={r.id}>
                <button className="link" onClick={() => void attempt(() => api.openReceipt(r.id))}><Icon name="attach_file" />{r.file}</button>
                <ConfirmButton confirm="Lösen" onConfirm={() => void attempt(() => api.removeReceipt(r.id), 'Der Beleg liegt wieder bei den neuen')}><Icon name="undo" /><span className="sr">Zuordnung lösen</span></ConfirmButton>
              </li>
            ))}
          </ul>
        )}
        <label className="button">
          <Icon name="add" />Beleg hinzufügen
          <input type="file" className="sr" multiple accept=".pdf,.png,.jpg,.jpeg,.webp,.gif,.heic,.tif,.tiff,.txt,.eml,.xml" aria-label="Beleg hinzufügen" onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ''; void attempt(async () => { for (const f of files) await api.attachReceipt(tx.id, await sourceOf(f)); }, 'Beleg angehängt'); }} />
        </label>
        <small>Oder zieh eine Datei auf den Umsatz in der Liste.</small>
      </div>
      <dl>{details.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      <div className="row">
        {tx.iban && <button onClick={() => onPay(paymentFromTx(tx))}>{tx.amount > 0 ? 'Zurücküberweisen' : 'Erneut überweisen'}</button>}
        {account.source.kind === 'manuell' && (
          <>
            <button onClick={onEdit}><Icon name="edit" />Bearbeiten</button>
            <ConfirmButton confirm="Wirklich löschen" onConfirm={() => void attempt(() => dispatch({ type: 'tx/delete', ids: [tx.id] }))}><Icon name="delete" />Löschen</ConfirmButton>
          </>
        )}
      </div>
      {splitting && <SplitDialog tx={tx} onClose={() => setSplitting(false)} />}
      {rule && <RuleDialog rule={rule} onClose={() => setRule(undefined)} />}
    </aside>
  );
}

function Many({ transactions, onClose }: { transactions: Tx[]; onClose(): void }) {
  const { dispatch, attempt } = useStore();
  const ids = transactions.map((t) => t.id);
  const [category, setCategory] = useState<string>();
  const allDone = transactions.every((t) => t.done);
  return (
    <aside className="inspector" aria-label="Mehrere Umsätze">
      <button className="quiet close" onClick={onClose} aria-label="Auswahl aufheben"><Icon name="close" /></button>
      <h2>{transactions.length} Umsätze ausgewählt</h2>
      <p className="figure"><Money cents={transactions.reduce((s, t) => s + t.amount, 0)} tone /></p>
      <Field label="Kategorie für alle"><CategorySelect value={category} empty="Auswählen" onChange={(id) => { setCategory(id); if (id) void attempt(() => dispatch({ type: 'tx/category', ids, categoryId: id }), 'Kategorie gesetzt'); }} /></Field>
      <button onClick={() => void attempt(() => dispatch({ type: 'tx/edit', ids, changes: { done: !allDone } }))}>{allDone ? 'Alle als offen markieren' : 'Alle als erledigt markieren'}</button>
    </aside>
  );
}

function SplitDialog({ tx, onClose }: { tx: Tx; onClose(): void }) {
  const { dispatch, attempt } = useStore();
  const sign = tx.amount < 0 ? -1 : 1;
  // Beträge ohne Vorzeichen eingeben; das Vorzeichen kommt vom Umsatz.
  const [rows, setRows] = useState<(Omit<Split, 'amount'> & { amount?: number })[]>(
    tx.splits?.length ? tx.splits.map((s) => ({ ...s, amount: s.amount * sign })) : [{ id: newId(), amount: Math.abs(tx.amount), categoryId: tx.categoryId }, { id: newId() }],
  );
  const rest = Math.abs(tx.amount) - rows.reduce((s, r) => s + (r.amount ?? 0), 0);
  const change = (id: string, next: Partial<(typeof rows)[number]>) => setRows(rows.map((r) => (r.id === id ? { ...r, ...next } : r)));
  const save = (splits?: Split[]) => void attempt(() => dispatch({ type: 'tx/split', id: tx.id, splits })).then((ok) => ok && onClose());
  return (
    <Dialog title={`${formatMoney(Math.abs(tx.amount), tx.currency)} aufteilen`} onClose={onClose} wide>
      {rows.map((r, i) => (
        <div className="split-row" key={r.id}>
          <CategorySelect value={r.categoryId} onChange={(categoryId) => change(r.id, { categoryId })} label={`Kategorie Teil ${i + 1}`} />
          <input aria-label={`Notiz Teil ${i + 1}`} placeholder="Notiz" value={r.note ?? ''} onChange={(e) => change(r.id, { note: e.target.value || undefined })} />
          <AmountInput aria-label={`Betrag Teil ${i + 1}`} value={r.amount} onChange={(amount) => change(r.id, { amount })} />
          <button className="quiet" disabled={rows.length <= 2} aria-label={`Teil ${i + 1} entfernen`} onClick={() => setRows(rows.filter((x) => x.id !== r.id))}><Icon name="close" /></button>
        </div>
      ))}
      <div className="row">
        <button onClick={() => setRows([...rows, { id: newId(), amount: rest > 0 ? rest : undefined }])}><Icon name="add" />Teil hinzufügen</button>
        <span className={rest ? 'problem' : 'muted'}>{rest > 0 ? `Noch ${formatMoney(rest, tx.currency)} zu verteilen` : rest < 0 ? `${formatMoney(-rest, tx.currency)} zu viel` : 'Geht genau auf'}</span>
      </div>
      <footer>
        {tx.splits?.length ? <button className="quiet" onClick={() => save(undefined)}><Icon name="call_merge" />Aufteilung aufheben</button> : null}
        <button className="primary" disabled={rest !== 0 || rows.some((r) => !r.amount)} onClick={() => save(rows.map((r) => ({ ...r, amount: r.amount! * sign })))}><Icon name="check" />Aufteilung speichern</button>
      </footer>
    </Dialog>
  );
}

function TxDialog({ tx, onClose }: { tx: Tx; onClose(): void }) {
  const { data, dispatch, attempt } = useStore();
  const [draft, setDraft] = useState<Tx>(tx);
  const [amount, setAmount] = useState<number | undefined>(tx.amount ? Math.abs(tx.amount) : undefined);
  const [income, setIncome] = useState(tx.amount > 0);
  const exists = data.transactions.some((t) => t.id === tx.id);
  return (
    <Dialog title={exists ? 'Umsatz bearbeiten' : 'Umsatz eintragen'} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        const next = { ...draft, valueDate: draft.date, amount: income ? amount! : -amount! };
        const { name, purpose, date, valueDate } = next;
        void attempt(() => dispatch(exists ? { type: 'tx/edit', ids: [tx.id], changes: { name, purpose, date, valueDate, amount: next.amount } } : { type: 'tx/add', transactions: [next] })).then((ok) => ok && onClose());
      }}>
        <div className="row">
          <label className="check"><input type="radio" checked={!income} onChange={() => setIncome(false)} /> Ausgabe</label>
          <label className="check"><input type="radio" checked={income} onChange={() => setIncome(true)} /> Einnahme</label>
        </div>
        <Field label="Betrag"><AmountInput autoFocus value={amount} onChange={setAmount} /></Field>
        <Field label="Name"><input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
        <Field label="Verwendungszweck"><input value={draft.purpose} onChange={(e) => setDraft({ ...draft, purpose: e.target.value })} /></Field>
        <Field label="Datum"><input type="date" required value={draft.date} onChange={(e) => setDraft({ ...draft, date: e.target.value })} /></Field>
        <footer><button className="primary" disabled={!amount || !draft.date}><Icon name="check" />Speichern</button></footer>
      </form>
    </Dialog>
  );
}
