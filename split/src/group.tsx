import { useState } from 'react';
import { formatDate, formatMoney } from '../../src/core/format.ts';
import { balances, newestFirst, settle, toCsv, totals, type Entry, type Group, type Member } from './core.ts';
import { addMember, deleteGroup, editMember, entriesOf, removeMember, renameGroup, unlinkMember, useApp, type State } from './data.ts';
import { categoryIcon, categoryName, Icon, Money, onSubmit, Page, Problem, useAction } from './parts.tsx';

export function GroupPage({ s, group, tab }: { s: State; group: Group; tab: 'eintraege' | 'ausgleich' }) {
  const members = s.members.filter((m) => m.group_id === group.id);
  const entries = entriesOf(s, group.id);
  const me = members.find((m) => m.user_id === s.user);
  const standing = balances(members, entries);
  const mine = standing.get(me?.id ?? '') ?? 0;
  const { all, mine: share } = totals(entries, me?.id);
  const home = `#/g/${group.id}`;
  return (
    <Page title={group.name} back="#/" action={<a className="round" href={`${home}/personen`} aria-label="Personen und Einladung"><Icon name="group" /></a>}>
      <section className="hero">
        <p>{mine > 0 ? 'Du bekommst' : mine < 0 ? 'Du schuldest' : 'Alles ausgeglichen'}</p>
        {mine !== 0 && <strong>{formatMoney(Math.abs(mine))}</strong>}
        <small>Zusammen ausgegeben {formatMoney(all)}, dein Teil {formatMoney(share)}</small>
      </section>
      <nav className="tabs">
        <a href={home} aria-current={tab === 'eintraege' ? 'page' : undefined}>Einträge</a>
        <a href={`${home}/ausgleich`} aria-current={tab === 'ausgleich' ? 'page' : undefined}>Ausgleich</a>
      </nav>
      {tab === 'eintraege' ? <Entries s={s} group={group} members={members} entries={entries} me={me} /> : <Settlement group={group} members={members} standing={standing} me={me} />}
      <a className="button primary floating" href={`${home}/neu`}><Icon name="add" />Eintrag</a>
    </Page>
  );
}

const nameOf = (members: Member[], id: string): string => members.find((m) => m.id === id)?.name ?? 'Unbekannt';

/** Was ein Eintrag am Stand einer Person ändert. */
const effect = (e: Entry, me?: string): number => balances([], [e]).get(me ?? '') ?? 0;

function Entries({ s, group, members, entries, me }: { s: State; group: Group; members: Member[]; entries: Entry[]; me?: Member }) {
  const [query, setQuery] = useState('');
  const all = newestFirst(entries);
  const q = query.trim().toLowerCase();
  const shown = q ? all.filter((e) => [e.title, e.note, e.category && categoryName(e.category), nameOf(members, e.payer_id)].some((t) => t?.toLowerCase().includes(q))) : all;
  const waiting = new Set(s.pending.map((e) => e.id));
  if (!all.length) return <p className="empty">Noch keine Einträge. Trage die erste gemeinsame Ausgabe ein.</p>;
  const line = (e: Entry) => {
    const who = nameOf(members, e.payer_id);
    if (e.kind === 'ausgleich') return `${who} an ${nameOf(members, e.shares[0]?.member ?? '')}`;
    return `${who} ${e.kind === 'einnahme' ? 'bekommen' : 'bezahlt'}`;
  };
  return (
    <>
      {all.length > 8 && <input type="search" aria-label="Einträge durchsuchen" placeholder="Suchen" value={query} onChange={(e) => setQuery(e.target.value)} />}
      {!shown.length && <p className="empty">Nichts gefunden.</p>}
      <ul className="list entries">
        {shown.map((e, i) => (
          <li key={e.id}>
            {shown[i - 1]?.date !== e.date && <h2>{formatDate(e.date)}</h2>}
            <a href={`#/g/${group.id}/e/${e.id}`}>
              <Icon name={e.kind === 'ausgabe' ? categoryIcon(e.category) : e.kind} />
              <span className="grow"><strong>{e.title}</strong><small>{line(e)}{waiting.has(e.id) && ', wartet auf Netz'}</small></span>
              <span className="end"><Money cents={e.amount} />{me && <small><Money cents={effect(e, me.id)} signed /></small>}</span>
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}

function Settlement({ group, members, standing, me }: { group: Group; members: Member[]; standing: Map<string, number>; me?: Member }) {
  const transfers = settle(standing);
  const most = Math.max(1, ...[...standing.values()].map(Math.abs));
  const you = (id: string) => (id === me?.id ? 'Du' : nameOf(members, id));
  return (
    <>
      <h2>Stand</h2>
      <ul className="standing">
        {members.map((m) => {
          const cents = standing.get(m.id) ?? 0;
          return (
            <li key={m.id}>
              <span>{you(m.id)}</span>
              <span className="beam" aria-hidden><i className={cents < 0 ? 'minus' : 'plus'} style={{ width: `${(Math.abs(cents) / most) * 50}%` }} /></span>
              <Money cents={cents} signed />
            </li>
          );
        })}
      </ul>
      <h2>So gleicht ihr aus</h2>
      {!transfers.length && <p className="empty">Niemand schuldet etwas.</p>}
      <ul className="list">
        {transfers.map((t) => (
          <li key={t.from + t.to}>
            <a href={`#/g/${group.id}/neu?art=ausgleich&von=${t.from}&an=${t.to}&betrag=${t.amount}`}>
              <span className="grow"><strong>{you(t.from)} an {t.to === me?.id ? 'dich' : nameOf(members, t.to)}</strong><small>Als bezahlt eintragen</small></span>
              <Money cents={t.amount} /><Icon name="next" />
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}

export function PeoplePage({ s, group }: { s: State; group: Group }) {
  const members = s.members.filter((m) => m.group_id === group.id);
  const [name, setName] = useState('');
  const { busy, problem, run } = useAction();
  const token = s.invites[group.id];
  const link = `${location.origin}${location.pathname}#/beitreten/${token}`;
  const [copied, setCopied] = useState(false);
  const founder = group.created_by === s.user;

  const invite = async () => {
    if (navigator.share) {
      // Wer das Teilen abbricht, hat keinen Fehler gemacht.
      await navigator.share({ title: 'HoneySplit', text: `Führe mit mir „${group.name}“`, url: link }).catch((e: unknown) => { if ((e as Error).name !== 'AbortError') throw e; });
      return;
    }
    await navigator.clipboard.writeText(link);
    setCopied(true);
  };
  const exportCsv = () => {
    const file = new Blob([toCsv(members, entriesOf(s, group.id), categoryName)], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = `${group.name.replace(/[^\p{L}\p{N} _-]/gu, '')}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };

  return (
    <Page title={group.name} back={`#/g/${group.id}`}>
      <Problem text={problem} />
      <section className="card">
        <h2>Einladen</h2>
        <p>Wer diesen Link öffnet und sich anmeldet, kann alles in dieser Gruppe sehen und ändern.</p>
        <button className="primary" disabled={!token} onClick={() => run(invite)}><Icon name="share" />{copied ? 'Link kopiert' : 'Link teilen'}</button>
      </section>
      <h2>Personen</h2>
      <p className="muted">Der Anteil belegt neue Ausgaben vor, etwa 60 und 40. Bestehende Einträge bleiben, wie sie sind.</p>
      <ul className="people">
        {members.map((m) => <Person key={m.id} m={m} founder={founder} />)}
      </ul>
      <form className="inline" onSubmit={onSubmit(() => run(async () => { await addMember(group.id, name); setName(''); }))}>
        <label className="grow">Weitere Person<input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" /></label>
        <button disabled={busy || !name.trim()}>Hinzufügen</button>
      </form>
      <h2>Gruppe</h2>
      <div className="stack">
        <button onClick={() => { const next = prompt('Neuer Name der Gruppe', group.name); if (next?.trim()) run(() => renameGroup(group.id, next)); }}>Umbenennen</button>
        <button onClick={exportCsv}>Als CSV-Tabelle sichern</button>
        {founder && <button className="danger" disabled={busy} onClick={() => { if (confirm(`„${group.name}“ mit allen Einträgen für alle löschen? Das lässt sich nicht rückgängig machen.`)) run(() => deleteGroup(group.id)); }}>Gruppe löschen</button>}
      </div>
    </Page>
  );
}

function Person({ m, founder }: { m: Member; founder: boolean }) {
  const s = useApp();
  const self = m.user_id === s.user;
  const [name, setName] = useState(m.name);
  const [weight, setWeight] = useState(String(m.weight));
  const { busy, problem, run } = useAction();
  const save = () => {
    const w = Number(weight);
    const valid = name.trim() && /^\d+$/.test(weight) && w <= 1000;
    if (!valid) {
      setName(m.name);
      setWeight(String(m.weight));
    } else if (name.trim() !== m.name || w !== m.weight) run(() => editMember(m.id, { name: name.trim(), weight: w }));
  };
  return (
    <li>
      <div className="inline">
        <label className="grow">{self ? 'Du' : m.user_id ? 'Dabei' : 'Noch ohne Konto'}<input maxLength={60} value={name} onChange={(e) => setName(e.target.value)} onBlur={save} /></label>
        <label className="narrow">Anteil<input inputMode="numeric" value={weight} onChange={(e) => setWeight(e.target.value)} onBlur={save} /></label>
        {!m.user_id && <button className="round" disabled={busy} aria-label={`${m.name} entfernen`} onClick={() => run(() => removeMember(m.id))}><Icon name="close" /></button>}
        {m.user_id && (self || founder) && (
          <button className="quiet" disabled={busy} onClick={() => {
            if (confirm(self ? 'Diese Gruppe verlassen? Deine Einträge bleiben für die anderen erhalten.' : `${m.name} den Zugang entziehen? Die Einträge bleiben, der Einladungslink wird neu.`)) run(() => unlinkMember(m.id));
          }}>{self ? 'Verlassen' : 'Trennen'}</button>
        )}
      </div>
      <Problem text={problem} />
    </li>
  );
}
