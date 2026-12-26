import { useEffect, useState } from 'react';
import { balances } from './core.ts';
import { configured, createGroup, dismissProblem, entriesOf, joinGroup, peekInvite, signIn, signOut, useApp, type Invite, type State } from './data.ts';
import { EntryForm } from './entry.tsx';
import { GroupPage, PeoplePage } from './group.tsx';
import { Icon, Money, onSubmit, Page, Problem, useAction } from './parts.tsx';

/** Adressen stehen hinter dem #, damit die App auf jedem einfachen Webspeicher läuft und Einladungscodes nie beim Webserver landen. */
export const go = (path: string, replace = false): void => {
  if (replace) location.replace(`#${path}`);
  else location.hash = path;
};

function useRoute(): string {
  const [path, setPath] = useState(location.hash.slice(1) || '/');
  useEffect(() => {
    const changed = () => {
      setPath(location.hash.slice(1) || '/');
      scrollTo(0, 0);
    };
    addEventListener('hashchange', changed);
    return () => removeEventListener('hashchange', changed);
  }, []);
  return path;
}

export function App() {
  const s = useApp();
  const path = useRoute();
  if (!configured) return <Page title="HoneySplit"><p>Diese Fassung ist noch mit keiner Datenbank verbunden.</p></Page>;
  if (!s.user) return <SignIn invited={path.startsWith('/beitreten/')} />;
  return (
    <>
      {(s.offline || s.pending.length > 0) && (
        <p className="strip" role="status">
          <Icon name="offline" />
          {s.offline ? 'Ohne Netz' : 'Wird gesendet'}{s.pending.length > 0 && `, ${s.pending.length === 1 ? '1 Eintrag wartet' : `${s.pending.length} Einträge warten`}`}
        </p>
      )}
      {s.problem && (
        <div className="strip bad" role="alert"><span>{s.problem}</span><button className="round" aria-label="Meldung schließen" onClick={dismissProblem}><Icon name="close" /></button></div>
      )}
      <Screen s={s} path={path} />
    </>
  );
}

function Screen({ s, path }: { s: State; path: string }) {
  const [route = '', query = ''] = path.split('?');
  const [, area, id = '', sub, entryId] = route.split('/');
  if (area === 'beitreten') return <Join key={id} token={id} />;
  if (area === 'neu') return <NewGroup />;
  if (area !== 'g') return <Groups s={s} />;
  const group = s.groups.find((g) => g.id === id);
  if (!group) return <Page title="Gruppe" back="#/"><p className="muted">{s.ready ? 'Diese Gruppe gibt es nicht mehr, oder du gehörst nicht dazu.' : 'Wird geladen …'}</p></Page>;
  if (sub === 'personen') return <PeoplePage s={s} group={group} />;
  if (sub === 'neu') return <EntryForm key={path} s={s} group={group} preset={new URLSearchParams(query)} />;
  const entry = sub === 'e' ? entriesOf(s, id).find((e) => e.id === entryId && !e.deleted_at) : undefined;
  if (entry) return <EntryForm key={entry.id} s={s} group={group} entry={entry} />;
  return <GroupPage key={id} s={s} group={group} tab={sub === 'ausgleich' ? 'ausgleich' : 'eintraege'} />;
}

function SignIn({ invited }: { invited: boolean }) {
  const [fresh, setFresh] = useState(invited);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { busy, problem, run } = useAction();
  return (
    <div className="gate">
      <form onSubmit={onSubmit(() => run(() => signIn(email.trim(), password, fresh)))}>
        <img src="./icon-192.png" alt="" width="64" height="64" />
        <h1>HoneySplit</h1>
        <p>{invited ? 'Du wurdest eingeladen, gemeinsame Kosten zu führen. Lege ein Konto an oder melde dich an.' : 'Gemeinsame Kosten führen und fair aufteilen.'}</p>
        <label>E-Mail<input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label>Passwort<input type="password" autoComplete={fresh ? 'new-password' : 'current-password'} required minLength={fresh ? 10 : undefined} value={password} onChange={(e) => setPassword(e.target.value)} />
          {fresh && <small>Mindestens 10 Zeichen. Am besten im Passwortmanager sichern, es lässt sich nicht per E-Mail zurücksetzen.</small>}
        </label>
        <Problem text={problem} />
        <button className="primary" disabled={busy}>{fresh ? 'Konto anlegen' : 'Anmelden'}</button>
        <button type="button" className="quiet" onClick={() => setFresh(!fresh)}>{fresh ? 'Ich habe schon ein Konto' : 'Neues Konto anlegen'}</button>
      </form>
    </div>
  );
}

function Groups({ s }: { s: State }) {
  const { busy, problem, run } = useAction();
  const leave = () => {
    if (s.pending.length && !confirm('Einige Einträge sind noch nicht gesendet und gehen beim Abmelden verloren. Trotzdem abmelden?')) return;
    run(signOut);
  };
  return (
    <Page title="Gruppen" action={<button className="quiet" disabled={busy} onClick={leave}>Abmelden</button>}>
      <Problem text={problem} />
      {!s.ready && <p className="muted">Wird geladen …</p>}
      <ul className="list">
        {s.groups.map((g) => {
          const members = s.members.filter((m) => m.group_id === g.id);
          const me = members.find((m) => m.user_id === s.user);
          const mine = balances(members, entriesOf(s, g.id)).get(me?.id ?? '') ?? 0;
          return (
            <li key={g.id}>
              <a href={`#/g/${g.id}`}>
                <span className="grow"><strong>{g.name}</strong><small>{members.map((m) => m.name).join(', ')}</small></span>
                <span className="end">{mine ? <><Money cents={mine} signed /><small>{mine > 0 ? 'bekommst du' : 'schuldest du'}</small></> : <small>ausgeglichen</small>}</span>
              </a>
            </li>
          );
        })}
      </ul>
      {s.ready && !s.groups.length && <p className="empty">Lege eine Gruppe für euren Haushalt, eine Reise oder ein Geschenk an. Die anderen lädst du danach per Link ein.</p>}
      <a className="button primary" href="#/neu"><Icon name="add" />Neue Gruppe</a>
      <JoinByCode />
    </Page>
  );
}

/** Auf dem iPhone öffnet ein Link den Browser statt der App vom Startbildschirm. Dort lässt er sich hier einfügen. */
function JoinByCode() {
  const [text, setText] = useState('');
  const token = /([0-9a-f]{64})\s*$/.exec(text)?.[1];
  return (
    <form className="inline" onSubmit={onSubmit(() => { if (token) go(`/beitreten/${token}`); })}>
      <label className="grow">Einladungslink<input value={text} onChange={(e) => setText(e.target.value)} placeholder="Hier einfügen" autoCapitalize="off" /></label>
      <button disabled={!token}>Beitreten</button>
    </form>
  );
}

function NewGroup() {
  const [name, setName] = useState('');
  const [me, setMe] = useState('');
  const [others, setOthers] = useState(['']);
  const { busy, problem, run } = useAction();
  return (
    <Page title="Neue Gruppe" back="#/">
      <form onSubmit={onSubmit(() => run(async () => go(`/g/${await createGroup(name, me, others)}/personen`, true)))}>
        <label>Name der Gruppe<input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Haushalt" /></label>
        <label>Dein Name<input required maxLength={60} autoComplete="given-name" value={me} onChange={(e) => setMe(e.target.value)} /></label>
        <fieldset>
          <legend>Wer ist noch dabei?</legend>
          {others.map((o, i) => <input key={i} aria-label={`Person ${i + 2}`} maxLength={60} value={o} onChange={(e) => setOthers(others.with(i, e.target.value))} placeholder="Name" />)}
          <button type="button" className="quiet" onClick={() => setOthers([...others, ''])}><Icon name="add" />Weitere Person</button>
        </fieldset>
        <Problem text={problem} />
        <button className="primary" disabled={busy}>Gruppe anlegen</button>
      </form>
    </Page>
  );
}

function Join({ token }: { token: string }) {
  const [invite, setInvite] = useState<Invite | null>();
  const [name, setName] = useState('');
  const { busy, problem, run } = useAction();
  useEffect(() => {
    run(async () => {
      const found = await peekInvite(token);
      if (found?.joined) go(`/g/${found.group_id}`, true);
      else setInvite(found);
    });
    // Nur beim Öffnen des Links.
  }, [token]);
  const join = (who: { member?: string; name?: string }) => run(async () => go(`/g/${await joinGroup(token, who)}`, true));
  return (
    <Page title={invite ? invite.name : 'Einladung'} back="#/">
      {invite === null && <p>Diese Einladung gilt nicht mehr. Lass dir einen neuen Link schicken.</p>}
      {invite && (
        <>
          <h2>Wer bist du?</h2>
          <ul className="list">
            {invite.free.map((m) => <li key={m.id}><button disabled={busy} onClick={() => join({ member: m.id })}><span className="grow"><strong>{m.name}</strong></span><Icon name="next" /></button></li>)}
          </ul>
          <form className="inline" onSubmit={onSubmit(() => join({ name }))}>
            <label className="grow">{invite.free.length ? 'Nicht dabei? Dein Name' : 'Dein Name'}<input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></label>
            <button disabled={busy || !name.trim()}>Beitreten</button>
          </form>
        </>
      )}
      <Problem text={problem} />
    </Page>
  );
}
