import { useEffect, useMemo, useRef, useState } from 'react';
import type { Account, AssetKind, Trade, TradeKind } from '../core/types.ts';
import { formatDate, formatMoney } from '../core/format.ts';
import { addDays, today } from '../core/dates.ts';
import { ASSETS, TRADE_KINDS, allocation, daily, incomeMonths, isIncome, metrics, positions } from '../core/depot.ts';
import { exportTrades, importTrades, parseDecimal, plainDecimal } from '../core/trades.ts';
import { decodeText } from '../core/import.ts';
import { api, newId, useStore } from './state.tsx';
import { AmountInput, ConfirmButton, Dialog, Empty, Field, Money, seriesColor } from './parts.tsx';
import { BalanceChart, IncomeChart } from './charts.tsx';
import { Icon } from './icons.tsx';

const number = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 4 });
const percent = new Intl.NumberFormat('de-DE', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: 'exceptZero' });
const share = new Intl.NumberFormat('de-DE', { style: 'percent', maximumFractionDigits: 1 });
const assetColor = (asset: AssetKind): string => seriesColor(Object.keys(ASSETS).indexOf(asset));

const PERIODS = { monat: '1 Monat', laufend: 'Laufendes Jahr', jahr: '1 Jahr', drei: '3 Jahre', alles: 'Seit Beginn' };
type PeriodKey = keyof typeof PERIODS;

/** Ein Depot oder, ohne `account`, alle Depots zusammen. */
export function Portfolio({ account, onEdit, onAdd }: { account?: Account; onEdit?(): void; onAdd(): void }) {
  const { data, dispatch, attempt } = useStore();
  const now = today();
  const [period, setPeriod] = useState<PeriodKey>('jahr');
  const [editing, setEditing] = useState<Trade>();
  const [pricing, setPricing] = useState(false);
  const [all, setAll] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const depots = useMemo(() => (account ? [account] : data.accounts.filter((a) => a.type === 'depot')), [account, data.accounts]);
  const trades = useMemo(() => {
    const ids = new Set(depots.map((a) => a.id));
    return data.trades.filter((t) => ids.has(t.accountId));
  }, [data.trades, depots]);
  const first = useMemo(() => trades.reduce((d, t) => (t.date < d ? t.date : d), now), [trades, now]);
  const wanted = period === 'monat' ? addDays(now, -30) : period === 'laufend' ? `${now.slice(0, 4)}-01-01` : period === 'jahr' ? addDays(now, -365) : period === 'drei' ? addDays(now, -1095) : first;
  const from = wanted < first ? first : wanted;
  const held = useMemo(() => positions(trades, data.quotes, now), [trades, data.quotes, now]);
  const m = useMemo(() => metrics(trades, data.quotes, from, now), [trades, data.quotes, from, now]);
  const history = useMemo(() => daily(trades, data.quotes, from, now).map((d) => ({ date: d.date, balance: d.value })), [trades, data.quotes, from, now]);
  const income = useMemo(() => incomeMonths(trades, now), [trades, now]);
  const split = allocation(held);
  const names = new Map(data.accounts.map((a) => [a.id, a.name]));
  const total = held.reduce((s, p) => s + p.value, 0);
  const lastYear = income.slice(0, 12).reduce((s, r) => s + r.received, 0);
  const nextYear = income.reduce((s, r) => s + r.expected, 0);
  const target = account ?? depots[0];
  const blank = (): Trade => ({ id: newId(), accountId: target!.id, date: now, kind: 'kauf', name: '', asset: 'etf', quantity: 0, price: 0, amount: 0, fees: 0, taxes: 0 });
  const rows = trades.toSorted((a, b) => b.date.localeCompare(a.date));

  const updateQuotes = async () => {
    const { updated, missing, problems } = await api.updateQuotes();
    if (problems.length) throw new Error(`${updated ? `Kurse für ${updated} Wertpapiere abgerufen. ` : ''}${problems.join(' ')}`);
    if (!updated) throw new Error('Kein Wertpapier hat eine ISIN oder ein Kürzel. Trage eines davon ein, dann findet HoneyHoney die Kurse.');
    return `Kurse für ${updated} Wertpapiere abgerufen${missing ? `, ${missing} ohne ISIN oder Kürzel bleiben beim alten Kurs` : ''}`;
  };
  // Beim Öffnen einmal still, höchstens alle sechs Stunden. Fehler zeigt erst der Knopf.
  const autoFetched = useRef(false);
  useEffect(() => {
    if (autoFetched.current || data.settings.fetchQuotes === false || !trades.length) return;
    autoFetched.current = true;
    if (!data.quotesAt || Date.now() - Date.parse(data.quotesAt) > 6 * 3_600_000) void api.updateQuotes().catch(() => undefined);
  }, [data.settings.fetchQuotes, data.quotesAt, trades.length]);

  const importFile = async (file: File) => {
    const { trades: read, skipped } = importTrades(decodeText(new Uint8Array(await file.arrayBuffer())), target!.id);
    const known = new Set(data.trades.map((t) => t.id));
    const fresh = read.filter((t) => !known.has(t.id));
    if (fresh.length) await dispatch({ type: 'trade/add', trades: fresh });
    return `${fresh.length ? `${fresh.length} Buchungen importiert` : 'Alle Buchungen aus der Datei sind schon da'}${skipped ? `, ${skipped} Zeilen waren nicht lesbar` : ''}`;
  };

  if (!depots.length) {
    return <Empty title="Noch kein Depot"><p>Lege ein Depot an und trage Käufe, Verkäufe und Dividenden ein oder importiere sie als CSV.</p><button className="primary" onClick={onAdd}><Icon name="add" />Konto hinzufügen</button></Empty>;
  }
  return (
    <div className="view scroll">
      <header className="head">
        <div><h1>{account?.name ?? 'Wertpapiere'}</h1>{onEdit && <button className="link" onClick={onEdit}><Icon name="edit" />Konto bearbeiten</button>}</div>
        <strong className="balance"><Money cents={total} /></strong>
      </header>
      <div className="tools">
        <select aria-label="Zeitraum" value={period} onChange={(e) => setPeriod(e.target.value as PeriodKey)}>{Object.entries(PERIODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <span className="grow" />
        <button className="primary" onClick={() => setEditing(blank())}><Icon name="add" />Buchung eintragen</button>
        {held.length > 0 && <button onClick={() => void attempt(async () => { const message = await updateQuotes(); void attempt(async () => {}, message); })}><Icon name="sync" />Kurse abrufen</button>}
        {held.length > 0 && <button onClick={() => setPricing(true)}><Icon name="edit_note" />Kurse eintragen</button>}
        <button onClick={() => fileInput.current?.click()}><Icon name="upload" />Importieren</button>
        <input ref={fileInput} type="file" hidden data-testid="import-trades" accept=".csv,.txt" onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void attempt(async () => { const message = await importFile(file); void attempt(async () => {}, message); });
        }} />
        {trades.length > 0 && <button onClick={() => void attempt(() => api.saveFile(`${account?.name ?? 'Wertpapiere'} ${now}.csv`, new TextEncoder().encode(`\uFEFF${exportTrades(trades)}`)), 'Datei gesichert')}><Icon name="download" />Exportieren</button>}
      </div>
      {!trades.length ? <Empty title="Noch keine Buchungen"><p>Trage deinen ersten Kauf ein oder importiere eine CSV-Datei mit den Spalten Datum, ISIN, Name, Typ, Transaktion, Preis, Anzahl, Gebühren, Steuern.</p></Empty> : (
        <>
          <div className="tiles">
            <div><span>Gewinn im Zeitraum</span><strong><Money cents={m.gain} tone /></strong></div>
            <div><span>Zeitgewichtete Rendite</span><strong>{percent.format(m.twr)}</strong></div>
            <div><span>Rendite pro Jahr (interner Zinsfuß)</span><strong>{m.irr === undefined ? 'Noch zu kurz' : percent.format(m.irr)}</strong></div>
            <div><span>Dividenden und Zinsen</span><strong><Money cents={m.income} /></strong></div>
            <div><span>Investiert</span><strong><Money cents={m.invested} /></strong></div>
            <div><span>Offener Kursgewinn</span><strong><Money cents={m.open} tone /></strong></div>
            <div><span>Realisierte Gewinne</span><strong><Money cents={m.realized} tone /></strong></div>
            <div><span>Steuern und Gebühren</span><strong><Money cents={m.costs} /></strong></div>
          </div>
          <section>
            <h2>Wertentwicklung</h2>
            <BalanceChart points={history} label="Wert der Wertpapiere im Zeitraum" />
            <p className="muted">{data.quotesAt ? `Kurse von Yahoo Finance, zuletzt abgerufen am ${new Date(data.quotesAt).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })}, ohne Gewähr. Wo keiner vorliegt, gilt der letzte Kurs aus deinen Buchungen oder dein eingetragener.` : 'Bewertet mit dem letzten bekannten Kurs: aus deinen Käufen und Verkäufen oder von dir eingetragen.'}</p>
          </section>
          <section>
            <h2>Positionen</h2>
            <table>
              <thead><tr><th>Wertpapier</th><th className="num">Stück</th><th className="num">Einstand</th><th className="num">Kurs</th><th className="num">Wert</th><th className="num">Kursgewinn</th><th className="num">Anteil</th></tr></thead>
              <tbody>
                {held.map((p) => (
                  <tr key={p.key}>
                    <td><strong>{p.name}</strong><small>{[ASSETS[p.asset], p.isin].filter(Boolean).join(', ')}{p.quantity < 0 && <span className="problem"> Mehr verkauft als gekauft: Hier fehlen Buchungen.</span>}</small></td>
                    <td className="num">{number.format(p.quantity)}</td>
                    <td className="num"><Money cents={p.cost} /><small>{p.quantity > 0 && `${formatMoney(Math.round(p.cost / p.quantity))} je Stück`}</small></td>
                    <td className="num">{p.price === undefined ? 'Kein Kurs' : formatMoney(Math.round(p.price * 100))}<small>{p.priceDate && formatDate(p.priceDate)}</small></td>
                    <td className="num"><Money cents={p.value} /></td>
                    <td className="num"><Money cents={p.gain} tone /><small>{p.cost > 0 && percent.format(p.gain / p.cost)}</small></td>
                    <td className="num">{total > 0 && share.format(Math.max(0, p.value) / total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!held.length && <p className="muted">Zurzeit hältst du keine Wertpapiere.</p>}
          </section>
          {split.length > 0 && (
            <section>
              <h2>Aufteilung</h2>
              <div className="alloc" role="img" aria-label={`Aufteilung nach Anlageklasse: ${split.map((a) => `${ASSETS[a.asset]} ${share.format(a.share)}`).join(', ')}`}>
                {split.map((a) => <i key={a.asset} title={`${ASSETS[a.asset]}: ${formatMoney(a.value)}`} style={{ flexGrow: a.value, background: assetColor(a.asset) }} />)}
              </div>
              <div className="alloc-legend">{split.map((a) => <span key={a.asset} className="legend"><i style={{ background: assetColor(a.asset) }} />{ASSETS[a.asset]} {share.format(a.share)}, {formatMoney(a.value)}</span>)}</div>
            </section>
          )}
          {(lastYear > 0 || nextYear > 0) && (
            <section>
              <h2>Dividenden und Zinsen</h2>
              <p>
                In den letzten zwölf Monaten kamen <b>{formatMoney(lastYear)}</b>{m.invested > 0 && lastYear > 0 && <>, das sind {share.format(lastYear / m.invested)} auf deinen Einstand</>}.
                {nextYear > 0 && <> Bleiben die Ausschüttungen je Stück gleich, kommen in den nächsten zwölf Monaten etwa <b>{formatMoney(nextYear)}</b>.</>}
              </p>
              <IncomeChart rows={income} />
            </section>
          )}
          <section>
            <h2>Buchungen</h2>
            <table>
              <thead><tr><th>Datum</th><th>Art</th><th>Wertpapier</th><th className="num">Stück</th><th className="num">Kurs</th><th className="num">Betrag</th><th /></tr></thead>
              <tbody>
                {rows.slice(0, all ? undefined : 30).map((t) => (
                  <tr key={t.id}>
                    <td>{formatDate(t.date)}</td>
                    <td>{TRADE_KINDS[t.kind]}</td>
                    <td>{t.name}{depots.length > 1 && <small>{names.get(t.accountId)}</small>}</td>
                    <td className="num">{!isIncome(t.kind) && number.format(t.quantity)}</td>
                    <td className="num">{!isIncome(t.kind) && formatMoney(Math.round(t.price * 100))}</td>
                    <td className="num"><Money cents={t.amount} /><small>{t.fees + t.taxes > 0 && `${formatMoney(t.fees + t.taxes)} Gebühren und Steuern`}</small></td>
                    <td className="num"><button className="link" onClick={() => setEditing(t)}><Icon name="edit" />Bearbeiten</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!all && rows.length > 30 && <div><button onClick={() => setAll(true)}>Alle {rows.length} Buchungen zeigen</button></div>}
          </section>
        </>
      )}
      {editing && <TradeDialog initial={editing} depots={depots} isNew={!data.trades.some((t) => t.id === editing.id)} onClose={() => setEditing(undefined)} />}
      {pricing && <QuotesDialog held={held} onClose={() => setPricing(false)} />}
    </div>
  );
}

function TradeDialog({ initial, depots, isNew, onClose }: { initial: Trade; depots: Account[]; isNew: boolean; onClose(): void }) {
  const { data, dispatch, attempt } = useStore();
  const [t, setT] = useState(initial);
  const [quantity, setQuantity] = useState(initial.quantity ? plainDecimal(initial.quantity) : '');
  const [price, setPrice] = useState(initial.price ? plainDecimal(initial.price) : '');
  const [tried, setTried] = useState(false);
  const income = isIncome(t.kind);
  const known = useMemo(() => new Map(data.trades.map((x) => [x.name, x])), [data.trades]);
  const q = parseDecimal(quantity);
  const p = parseDecimal(price);
  const problems = [
    !t.name.trim() && 'Der Name des Wertpapiers fehlt.',
    (!t.date || t.date > today()) && 'Das Datum fehlt oder liegt in der Zukunft.',
    t.isin && !/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(t.isin) && 'Die ISIN hat zwölf Zeichen und beginnt mit zwei Buchstaben.',
    !income && !(q && q > 0) && 'Die Stückzahl muss größer als null sein.',
    !income && !(p && p > 0) && 'Der Kurs muss größer als null sein.',
    income && t.amount <= 0 && 'Der Betrag muss größer als null sein.',
  ].filter((x): x is string => !!x);
  const save = () => {
    setTried(true);
    if (problems.length) return;
    const trade: Trade = { ...t, name: t.name.trim(), isin: t.isin || undefined, quantity: income ? 0 : q!, price: income ? 0 : p!, amount: income ? t.amount : Math.round(q! * p! * 100) };
    void attempt(() => dispatch({ type: 'trade/save', trade })).then((ok) => ok && onClose());
  };
  return (
    <Dialog title={isNew ? 'Buchung eintragen' : 'Buchung bearbeiten'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); save(); }}>
        {depots.length > 1 && <Field label="Depot"><select value={t.accountId} onChange={(e) => setT({ ...t, accountId: e.target.value })}>{depots.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>}
        <div className="grid">
          <Field label="Art"><select value={t.kind} onChange={(e) => setT({ ...t, kind: e.target.value as TradeKind })}>{Object.entries(TRADE_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <Field label="Datum"><input type="date" max={today()} value={t.date} onChange={(e) => setT({ ...t, date: e.target.value })} /></Field>
        </div>
        <Field label="Wertpapier">
          <input value={t.name} list="securities" autoFocus={isNew} onChange={(e) => {
            const same = known.get(e.target.value);
            setT({ ...t, name: e.target.value, ...(same ? { isin: same.isin, asset: same.asset } : {}) });
          }} />
        </Field>
        <datalist id="securities">{[...known.keys()].map((n) => <option key={n} value={n} />)}</datalist>
        <div className="grid">
          <Field label="ISIN (freiwillig)"><input value={t.isin ?? ''} spellCheck={false} maxLength={12} onChange={(e) => setT({ ...t, isin: e.target.value.trim().toUpperCase() })} /></Field>
          <Field label="Anlageklasse"><select value={t.asset} onChange={(e) => setT({ ...t, asset: e.target.value as AssetKind })}>{Object.entries(ASSETS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        </div>
        {income ? (
          <Field label="Betrag vor Steuern"><AmountInput value={t.amount || undefined} onChange={(c) => setT({ ...t, amount: c ?? 0 })} /></Field>
        ) : (
          <div className="grid">
            <Field label="Stück"><input className="amount" inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} /></Field>
            <Field label="Kurs je Stück in Euro"><input className="amount" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></Field>
            {q && p ? <small className="full">Zusammen {formatMoney(Math.round(q * p * 100))}</small> : null}
          </div>
        )}
        <div className="grid">
          <Field label="Gebühren"><AmountInput value={t.fees || undefined} onChange={(c) => setT({ ...t, fees: c ?? 0 })} /></Field>
          <Field label="Steuern"><AmountInput value={t.taxes || undefined} onChange={(c) => setT({ ...t, taxes: c ?? 0 })} /></Field>
        </div>
        {tried && problems.length > 0 && <ul className="problem" role="alert">{problems.map((x) => <li key={x}>{x}</li>)}</ul>}
        <footer>
          {!isNew && <ConfirmButton confirm="Buchung wirklich löschen" onConfirm={() => void attempt(() => dispatch({ type: 'trade/delete', id: t.id })).then((ok) => ok && onClose())}><Icon name="delete" />Löschen</ConfirmButton>}
          <button className="primary"><Icon name="check" />Speichern</button>
        </footer>
      </form>
    </Dialog>
  );
}

/** Ein Depot, dessen Bestand die Bank meldet. Käufe und Verkäufe kennt HoneyHoney hier nicht. */
export function BankDepot({ account, onEdit }: { account: Account; onEdit(): void }) {
  const { data } = useStore();
  const rows = data.holdings.filter((h) => h.accountId === account.id).toSorted((a, b) => b.value - a.value);
  return (
    <div className="view scroll">
      <header className="head">
        <div><h1>{account.name}</h1><button className="link" onClick={onEdit}><Icon name="edit" />Konto bearbeiten</button></div>
        <strong className="balance"><Money cents={account.balance} /></strong>
      </header>
      {!rows.length ? <Empty title="Kein Bestand">Die Bank hat für dieses Depot keine Wertpapiere gemeldet.</Empty> : (
        <section>
        <h2>Bestand</h2>
        <table>
          <thead><tr><th>Wertpapier</th><th className="num">Stück</th><th className="num">Einstand je Stück</th><th className="num">Kurs</th><th className="num">Wert</th></tr></thead>
          <tbody>
            {rows.map((h) => (
              <tr key={h.id}>
                <td><strong>{h.name}</strong><small>{h.isin ?? h.wkn}</small></td>
                <td className="num">{plainDecimal(h.quantity)}</td>
                <td className="num">{h.entryQuote === undefined ? '' : `${plainDecimal(h.entryQuote)} ${h.quoteCurrency ?? ''}`}</td>
                <td className="num">{h.quote === undefined ? 'Kein Kurs' : `${plainDecimal(h.quote)} ${h.quoteCurrency ?? ''}`}<small>{h.quoteDate && formatDate(h.quoteDate)}</small></td>
                <td className="num"><Money cents={h.value} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted">Bestand und Kurse laut {account.bankName}{account.updatedAt ? `, Stand ${new Date(account.updatedAt).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })}` : ''}. Rendite und Dividenden zeigt HoneyHoney nur für Depots, in denen du Käufe und Verkäufe führst.</p>
        </section>
      )}
    </div>
  );
}

function QuotesDialog({ held, onClose }: { held: { key: string; name: string; isin?: string; price?: number; priceDate?: string }[]; onClose(): void }) {
  const { data, dispatch, attempt } = useStore();
  const [date, setDate] = useState(today());
  const [prices, setPrices] = useState<Record<string, string>>({});
  const saved = useMemo(() => new Map(data.symbols.map((s) => [s.key, s.symbol])), [data.symbols]);
  const [symbols, setSymbols] = useState<Record<string, string>>({});
  const quotes = held.flatMap((p) => {
    const price = parseDecimal(prices[p.key] ?? '');
    return price && price > 0 ? [{ key: p.key, date, price }] : [];
  });
  const changed = Object.entries(symbols).filter(([key, symbol]) => symbol.trim() !== (saved.get(key) ?? ''));
  const save = async () => {
    for (const [key, symbol] of changed) await dispatch({ type: 'symbol/save', key, symbol });
    if (quotes.length) await dispatch({ type: 'quote/save', quotes });
  };
  return (
    <Dialog title="Kurse eintragen" onClose={onClose} wide>
      <form onSubmit={(e) => { e.preventDefault(); void attempt(save, 'Gespeichert').then((ok) => ok && onClose()); }}>
        <p className="muted">Kurse ruft HoneyHoney über die ISIN bei Yahoo Finance ab. Findet es ein Wertpapier nicht oder am falschen Handelsplatz, trage das Kürzel von dort ein, zum Beispiel EUNL.DE. Für alles andere trägst du den Kurs je Stück in Euro selbst ein.</p>
        <Field label="Eingetragene Kurse gelten für den"><input type="date" max={today()} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <div className="quotes">
          <small>Wertpapier</small><small>Kürzel bei Yahoo Finance</small><small>Kurs in Euro</small>
          {held.map((p) => (
            <div key={p.key} style={{ display: 'contents' }}>
              <span>{p.name}<small style={{ display: 'block' }}>{p.price === undefined ? 'Noch kein Kurs' : `Zuletzt ${formatMoney(Math.round(p.price * 100))} am ${formatDate(p.priceDate!)}`}</small></span>
              <input aria-label={`Kürzel ${p.name}`} spellCheck={false} placeholder={p.isin ? 'über die ISIN' : 'keine ISIN'} value={symbols[p.key] ?? saved.get(p.key) ?? ''} onChange={(e) => setSymbols({ ...symbols, [p.key]: e.target.value })} />
              <input className="amount" inputMode="decimal" aria-label={`Kurs ${p.name}`} value={prices[p.key] ?? ''} onChange={(e) => setPrices({ ...prices, [p.key]: e.target.value })} />
            </div>
          ))}
        </div>
        <footer><button className="primary" disabled={(!quotes.length && !changed.length) || !date}><Icon name="check" />Speichern</button></footer>
      </form>
    </Dialog>
  );
}
