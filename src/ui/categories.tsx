import { useMemo, useState } from 'react';
import type { Category, Condition, Rule, RuleField, RuleOp } from '../core/types.ts';
import { categoryTree, conditionProblem, ruleMatches, withDescendants } from '../core/categories.ts';

import { newId, useStore } from './state.tsx';
import { CategoryName, CategorySelect, ConfirmButton, Dialog, Field, seriesColor } from './parts.tsx';
import { Icon } from './icons.tsx';

const seriesColorNames = ['Blau', 'Orange', 'Türkis', 'Gelb', 'Rosa', 'Grün', 'Violett', 'Rot'];
const FIELDS: Record<RuleField, string> = { alles: 'Irgendein Feld', name: 'Name', zweck: 'Verwendungszweck', iban: 'IBAN', buchungstext: 'Buchungstext', glaeubiger: 'Gläubiger-ID', betrag: 'Betrag' };
const OPS: Record<RuleOp, string> = { enthaelt: 'enthält', ist: 'ist', muster: 'passt auf Muster (* und ?)', regex: 'passt auf regulären Ausdruck', groesser: 'größer als', kleiner: 'kleiner als' };

export function Categories() {
  const { data, dispatch, attempt } = useStore();
  const [category, setCategory] = useState<Category>();
  const [rule, setRule] = useState<Rule>();
  const byId = useMemo(() => new Map(data.categories.map((c) => [c.id, c])), [data.categories]);
  const move = (i: number, by: -1 | 1) => {
    const ids = data.rules.map((r) => r.id);
    [ids[i], ids[i + by]] = [ids[i + by]!, ids[i]!];
    void attempt(() => dispatch({ type: 'rule/order', ids }));
  };
  return (
    <div className="view columns">
      <section>
        <header className="head"><h1>Kategorien</h1><button onClick={() => setCategory({ id: newId(), name: '', color: 0, inReports: true })}><Icon name="add" />Kategorie anlegen</button></header>
        <ul className="plain">
          {categoryTree(data.categories).map(({ category: c, depth }) => (
            <li key={c.id}>
              <button className="item" style={{ paddingLeft: 12 + depth * 22 }} onClick={() => setCategory(c)}>
                <CategoryName id={c.id} categories={byId} />
                {!c.inReports && <small>nicht in Auswertungen</small>}
              </button>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <header className="head"><h1>Regeln</h1><button onClick={() => setRule({ id: newId(), categoryId: '', mode: 'alle', conditions: [{ field: 'name', op: 'enthaelt', value: '' }] })}><Icon name="add" />Regel anlegen</button></header>
        <p className="muted">Regeln ordnen Umsätze von selbst zu. Passen mehrere, gewinnt die oberste. Was du von Hand zuordnest, bleibt unberührt.</p>
        {data.rules.length === 0 && <p>Noch keine Regeln. Am schnellsten geht es über einen Umsatz und „Regel daraus machen“.</p>}
        <ol className="rules">
          {data.rules.map((r, i) => (
            <li key={r.id}>
              <button className="item" onClick={() => setRule(r)}>
                <span>{r.conditions.map((c) => `${FIELDS[c.field]} ${OPS[c.op].replace(/ \(.*/, '')} „${c.value}“`).join(r.mode === 'alle' ? ' und ' : ' oder ')}</span>
                <CategoryName id={r.categoryId} categories={byId} />
              </button>
              <span className="order">
                <button className="quiet" disabled={i === 0} aria-label="Regel nach oben" onClick={() => move(i, -1)}><Icon name="arrow_upward" /></button>
                <button className="quiet" disabled={i === data.rules.length - 1} aria-label="Regel nach unten" onClick={() => move(i, 1)}><Icon name="arrow_downward" /></button>
              </span>
            </li>
          ))}
        </ol>
      </section>
      {category && <CategoryDialog category={category} onClose={() => setCategory(undefined)} />}
      {rule && <RuleDialog rule={rule} onClose={() => setRule(undefined)} />}
    </div>
  );
}

function CategoryDialog({ category, onClose }: { category: Category; onClose(): void }) {
  const { data, dispatch, attempt } = useStore();
  const [draft, setDraft] = useState(category);
  const exists = data.categories.some((c) => c.id === category.id);
  const own = withDescendants(data.categories, category.id);
  return (
    <Dialog title={exists ? 'Kategorie bearbeiten' : 'Kategorie anlegen'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void attempt(() => dispatch({ type: 'category/save', category: draft })).then((ok) => ok && onClose()); }}>
        <Field label="Name"><input autoFocus value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
        <Field label="Gehört zu">
          <select value={draft.parentId ?? ''} onChange={(e) => setDraft({ ...draft, parentId: e.target.value || undefined })}>
            <option value="">Eigene Hauptkategorie</option>
            {categoryTree(data.categories).filter(({ category: c }) => !own.has(c.id)).map(({ category: c, depth }) => <option key={c.id} value={c.id}>{'\u2003'.repeat(depth)}{c.name}</option>)}
          </select>
        </Field>
        {!draft.parentId && (
          <fieldset className="swatches">
            <legend>Farbe</legend>
            {seriesColorNames.map((name, i) => (
              <label key={name} title={name}><input type="radio" name="color" aria-label={name} checked={draft.color === i} onChange={() => setDraft({ ...draft, color: i })} /><i style={{ background: seriesColor(i) }} /></label>
            ))}
          </fieldset>
        )}
        <label className="check"><input type="checkbox" checked={draft.inReports} onChange={(e) => setDraft({ ...draft, inReports: e.target.checked })} /> In Auswertungen zeigen</label>
        <footer>
          {exists && <ConfirmButton confirm={own.size > 1 ? 'Mit Unterkategorien löschen' : 'Wirklich löschen'} onConfirm={() => void attempt(() => dispatch({ type: 'category/delete', id: category.id })).then((ok) => ok && onClose())}><Icon name="delete" />Löschen</ConfirmButton>}
          <button className="primary" disabled={!draft.name.trim()}><Icon name="check" />Speichern</button>
        </footer>
      </form>
    </Dialog>
  );
}

export function RuleDialog({ rule, onClose }: { rule: Rule; onClose(): void }) {
  const { data, dispatch, attempt } = useStore();
  const [draft, setDraft] = useState(rule);
  const exists = data.rules.some((r) => r.id === rule.id);
  const problem = draft.conditions.map(conditionProblem).find(Boolean) ?? (draft.categoryId ? undefined : 'Wähle eine Kategorie.');
  const hits = useMemo(() => (problem ? 0 : data.transactions.filter((t) => ruleMatches(t, draft)).length), [data.transactions, draft, problem]);
  const change = (i: number, next: Partial<Condition>) => {
    const merged = { ...draft.conditions[i]!, ...next };
    const amountOp = ['ist', 'groesser', 'kleiner'].includes(merged.op);
    if (merged.field === 'betrag' && !amountOp) merged.op = 'ist';
    if (merged.field !== 'betrag' && amountOp && merged.op !== 'ist') merged.op = 'enthaelt';
    setDraft({ ...draft, conditions: draft.conditions.with(i, merged) });
  };
  return (
    <Dialog title={exists ? 'Regel bearbeiten' : 'Regel anlegen'} onClose={onClose} wide>
      <form onSubmit={(e) => { e.preventDefault(); void attempt(() => dispatch({ type: 'rule/save', rule: draft }), 'Regel angewendet').then((ok) => ok && onClose()); }}>
        <Field label="Umsatz passt, wenn">
          <select value={draft.mode} onChange={(e) => setDraft({ ...draft, mode: e.target.value as Rule['mode'] })}>
            <option value="alle">alle Bedingungen zutreffen</option><option value="eine">mindestens eine Bedingung zutrifft</option>
          </select>
        </Field>
        {draft.conditions.map((c, i) => (
          <div className="condition" key={i}>
            <select aria-label="Feld" value={c.field} onChange={(e) => change(i, { field: e.target.value as RuleField })}>{Object.entries(FIELDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            <select aria-label="Vergleich" value={c.op} onChange={(e) => change(i, { op: e.target.value as RuleOp })}>
              {(Object.keys(OPS) as RuleOp[]).filter((o) => (c.field === 'betrag' ? ['ist', 'groesser', 'kleiner'] : ['enthaelt', 'ist', 'muster', 'regex']).includes(o)).map((o) => <option key={o} value={o}>{OPS[o]}</option>)}
            </select>
            <input aria-label="Wert" value={c.value} placeholder={c.field === 'betrag' ? '-50,00' : ''} onChange={(e) => change(i, { value: e.target.value })} />
            <button type="button" className="quiet" disabled={draft.conditions.length === 1} aria-label="Bedingung entfernen" onClick={() => setDraft({ ...draft, conditions: draft.conditions.toSpliced(i, 1) })}><Icon name="close" /></button>
          </div>
        ))}
        <button type="button" onClick={() => setDraft({ ...draft, conditions: [...draft.conditions, { field: 'zweck', op: 'enthaelt', value: '' }] })}><Icon name="add" />Bedingung hinzufügen</button>
        <Field label="Dann Kategorie"><CategorySelect value={draft.categoryId || undefined} empty="Auswählen" onChange={(id) => setDraft({ ...draft, categoryId: id ?? '' })} /></Field>
        <p className={problem ? 'problem' : 'muted'}>{problem ?? `Passt zurzeit auf ${hits} Umsätze.`}</p>
        <footer>
          {exists && <ConfirmButton confirm="Wirklich löschen" onConfirm={() => void attempt(() => dispatch({ type: 'rule/delete', id: rule.id })).then((ok) => ok && onClose())}><Icon name="delete" />Löschen</ConfirmButton>}
          <button className="primary" disabled={!!problem}><Icon name="check" />Regel speichern</button>
        </footer>
      </form>
    </Dialog>
  );
}
