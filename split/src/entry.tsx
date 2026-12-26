import { useState } from 'react';
import { formatMoney, parseAmount, plainAmount } from '../../src/core/format.ts';
import { go } from './App.tsx';
import { splitByWeight, type Entry, type Group, type Kind, type Share } from './core.ts';
import { deleteEntry, saveEntry, type State } from './data.ts';
import { CATEGORIES, categoryName, Money, onSubmit, Page, Problem } from './parts.tsx';

const KINDS: [Kind, string][] = [['ausgabe', 'Ausgabe'], ['ausgleich', 'Rückzahlung'], ['einnahme', 'Einnahme']];
const PAYER: Record<Kind, string> = { ausgabe: 'Bezahlt von', einnahme: 'Bekommen von', ausgleich: 'Von' };
const MOST = 1_000_000_000;

/** Heute nach der Uhr dieses Geräts. */
const localToday = (): string => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);

export function EntryForm({ s, group, entry, preset }: { s: State; group: Group; entry?: Entry; preset?: URLSearchParams }) {
  const members = s.members.filter((m) => m.group_id === group.id);
  const me = members.find((m) => m.user_id === s.user);
  const [id] = useState(() => entry?.id ?? crypto.randomUUID());
  const [kind, setKind] = useState<Kind>(entry?.kind ?? (preset?.get('art') === 'ausgleich' ? 'ausgleich' : 'ausgabe'));
  const [amountText, setAmount] = useState(() => (entry ? plainAmount(entry.amount) : Number(preset?.get('betrag')) ? plainAmount(Number(preset?.get('betrag'))) : ''));
  const [title, setTitle] = useState(entry?.title ?? '');
  const [date, setDate] = useState(entry?.date ?? localToday());
  const [payer, setPayer] = useState(entry?.payer_id ?? preset?.get('von') ?? me?.id ?? members[0]?.id ?? '');
  const [to, setTo] = useState(() => (entry?.kind === 'ausgleich' ? entry.shares[0]?.member : preset?.get('an')) ?? members.find((m) => m.id !== payer)?.id ?? '');
  const [category, setCategory] = useState(entry?.category ?? '');
  const [note, setNote] = useState(entry?.note ?? '');
  const [mode, setMode] = useState(entry?.mode ?? 'anteile');
  const shared = entry && entry.kind !== 'ausgleich' ? entry.shares : undefined;
  const [weights, setWeights] = useState<Record<string, string>>(() => Object.fromEntries(members.map((m) => [m.id, String(shared ? (shared.find((x) => x.member === m.id)?.weight ?? (shared.some((x) => x.member === m.id) ? 1 : 0)) : m.weight)])));
  const [amounts, setAmounts] = useState<Record<string, string>>(() => Object.fromEntries(shared?.map((x) => [x.member, plainAmount(x.amount)]) ?? []));
  const [problem, setProblem] = useState<string>();

  const amount = parseAmount(amountText) ?? 0;
  const byWeight = splitByWeight(Math.max(0, amount), members.map((m) => ({ member: m.id, weight: /^\d+$/.test(weights[m.id] ?? '') ? Number(weights[m.id]) : 0 })), id);
  const byAmount: Share[] = members.map((m) => ({ member: m.id, amount: parseAmount(amounts[m.id] ?? '') ?? 0 })).filter((x) => x.amount !== 0);
  const open = amount - byAmount.reduce((sum, x) => sum + x.amount, 0);
  const back = `/g/${group.id}`;

  const save = () => {
    if (amount <= 0 || amount > MOST) return setProblem('Trage einen Betrag ein.');
    let shares: Share[];
    if (kind === 'ausgleich') {
      if (!to || to === payer) return setProblem('Wähle zwei verschiedene Personen.');
      shares = [{ member: to, amount }];
    } else if (mode === 'anteile') {
      if (!byWeight.length) return setProblem('Wähle mindestens eine Person.');
      shares = byWeight;
    } else {
      const wrong = members.find((m) => amounts[m.id]?.trim() && (parseAmount(amounts[m.id]!) ?? -1) < 0);
      if (wrong) return setProblem(`Der Betrag bei ${wrong.name} stimmt nicht.`);
      if (open) return setProblem(open > 0 ? `Es fehlen noch ${formatMoney(open)}.` : `Es sind ${formatMoney(-open)} zu viel verteilt.`);
      shares = byAmount;
    }
    const chosen = kind === 'ausgabe' && category ? category : null;
    saveEntry({
      id, group_id: group.id, kind, amount, date, payer_id: payer, shares, category: chosen, note: note.trim() || null, deleted_at: null,
      mode: kind === 'ausgleich' ? 'betraege' : mode,
      title: title.trim() || (chosen ? categoryName(chosen) : KINDS.find(([k]) => k === kind)![1]),
    });
    go(back, true);
  };

  const people = members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>);
  return (
    <Page title={entry ? 'Eintrag ändern' : 'Neuer Eintrag'} back={`#${back}`}>
      <form noValidate onSubmit={onSubmit(save)}>
        <div className="segments" role="radiogroup" aria-label="Art">
          {KINDS.map(([k, label]) => <label key={k}><input type="radio" name="art" checked={kind === k} onChange={() => setKind(k)} />{label}</label>)}
        </div>
        <label className="big">Betrag in Euro<input inputMode="decimal" autoFocus={!entry && !amountText} value={amountText} onChange={(e) => setAmount(e.target.value)} placeholder="0,00" /></label>
        <label>{kind === 'ausgleich' ? 'Bezeichnung (optional)' : 'Wofür? (optional)'}<input maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={kind === 'ausgleich' ? 'Rückzahlung' : 'Wocheneinkauf'} /></label>
        <div className="pair">
          <label>{PAYER[kind]}<select value={payer} onChange={(e) => setPayer(e.target.value)}>{people}</select></label>
          {kind === 'ausgleich'
            ? <label>An<select value={to} onChange={(e) => setTo(e.target.value)}>{people}</select></label>
            : <label>Datum<input type="date" required value={date} onChange={(e) => e.target.value && setDate(e.target.value)} /></label>}
        </div>
        {kind === 'ausgleich' && <label>Datum<input type="date" required value={date} onChange={(e) => e.target.value && setDate(e.target.value)} /></label>}
        {kind === 'ausgabe' && (
          <label>Kategorie<select value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">Keine</option>
            {CATEGORIES.filter((c) => !c.parentId).map((top) => (
              <optgroup key={top.id} label={top.name}>
                {CATEGORIES.filter((c) => c.parentId === top.id).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                <option value={top.id}>{top.name} allgemein</option>
              </optgroup>
            ))}
          </select></label>
        )}
        {kind !== 'ausgleich' && (
          <fieldset>
            <legend>Aufteilen</legend>
            <div className="segments" role="radiogroup" aria-label="Aufteilen nach">
              <label><input type="radio" name="modus" checked={mode === 'anteile'} onChange={() => setMode('anteile')} />Nach Anteilen</label>
              <label><input type="radio" name="modus" checked={mode === 'betraege'} onChange={() => { setMode('betraege'); if (!byAmount.length) setAmounts(Object.fromEntries(byWeight.map((x) => [x.member, plainAmount(x.amount)]))); }} />Nach Beträgen</label>
            </div>
            <ul className="shares">
              {members.map((m) => {
                const weight = weights[m.id] ?? '0';
                const on = Number(weight) > 0;
                return (
                  <li key={m.id}>
                    {mode === 'anteile' ? (
                      <>
                        <label className="check grow"><input type="checkbox" checked={on} onChange={() => setWeights({ ...weights, [m.id]: on ? '0' : String(m.weight || 1) })} />{m.name}</label>
                        <input className="narrow" inputMode="numeric" aria-label={`Anteil ${m.name}`} value={weight} onChange={(e) => setWeights({ ...weights, [m.id]: e.target.value.replace(/\D/g, '').slice(0, 4) })} />
                        <Money cents={byWeight.find((x) => x.member === m.id)?.amount ?? 0} />
                      </>
                    ) : (
                      <label className="line"><span className="grow">{m.name}</span><input inputMode="decimal" value={amounts[m.id] ?? ''} placeholder="0,00" onChange={(e) => setAmounts({ ...amounts, [m.id]: e.target.value })} /></label>
                    )}
                  </li>
                );
              })}
            </ul>
            {mode === 'betraege' && open !== 0 && <p className="muted">{open > 0 ? `Noch ${formatMoney(open)} zu verteilen` : `${formatMoney(-open)} zu viel verteilt`}</p>}
          </fieldset>
        )}
        <label>Notiz<textarea rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <Problem text={problem} />
        <button className="primary">Speichern</button>
        {entry && <button type="button" className="danger" onClick={() => { if (confirm(`„${entry.title}“ löschen?`)) { deleteEntry(entry); go(back, true); } }}>Löschen</button>}
      </form>
    </Page>
  );
}
