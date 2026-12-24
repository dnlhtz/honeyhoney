import { useEffect, useState } from 'react';
import { api, useStore } from './state.tsx';
import { ConfirmButton, Field } from './parts.tsx';

export function SettingsView() {
  const { data, dispatch, attempt } = useStore();
  const [env, setEnv] = useState<'sandbox' | 'live'>('sandbox');
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [saved, setSaved] = useState<'sandbox' | 'live'>();
  const [checking, setChecking] = useState(false);
  const [passwords, setPasswords] = useState({ current: '', next: '', repeat: '' });
  useEffect(() => {
    void api.status().then(({ finapi }) => {
      if (!finapi) return;
      setEnv(finapi.environment);
      setClientId(finapi.clientId);
      setSaved(finapi.environment);
    });
  }, []);
  const { settings } = data;
  return (
    <div className="view scroll settings">
      <header className="head"><h1>Einstellungen</h1></header>
      <form onSubmit={(e) => {
        e.preventDefault();
        setChecking(true);
        void attempt(() => api.setFinapi({ environment: env, clientId, clientSecret: secret }), 'finAPI-Zugang geprüft und gespeichert').then((ok) => {
          setChecking(false);
          if (ok) { setSaved(env); setSecret(''); }
        });
      }}>
        <h2>finAPI-Zugang</h2>
        <p className="muted">finAPI ist der Dienst, über den HoneyHoney mit deiner Bank spricht. Client-ID und Secret bekommst du von finAPI. Beide bleiben verschlüsselt im Tresor.</p>
        <Field label="Umgebung" hint={env === 'sandbox' ? 'Testbanken mit erfundenem Geld' : 'Echte Banken. Braucht einen Vertrag mit finAPI.'}>
          <select value={env} onChange={(e) => setEnv(e.target.value as typeof env)}><option value="sandbox">Sandbox</option><option value="live">Live</option></select>
        </Field>
        <Field label="Client-ID"><input value={clientId} spellCheck={false} autoComplete="off" onChange={(e) => setClientId(e.target.value)} /></Field>
        <Field label="Client-Secret" hint={saved ? 'Gespeichert. Zum Ändern neu eingeben.' : undefined}><input type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} /></Field>
        <button className="primary" disabled={!clientId || !secret || checking}>{checking ? 'Wird geprüft …' : 'Prüfen und speichern'}</button>
      </form>
      <section>
        <h2>Verhalten</h2>
        <Field label="Tresor sperren nach">
          <select value={settings.autoLockMinutes} onChange={(e) => void attempt(() => dispatch({ type: 'settings', settings: { ...settings, autoLockMinutes: Number(e.target.value) } }))}>
            <option value={2}>2 Minuten ohne Eingabe</option><option value={10}>10 Minuten ohne Eingabe</option><option value={30}>30 Minuten ohne Eingabe</option><option value={0}>Nur von Hand und mit dem Bildschirm</option>
          </select>
        </Field>
        <label className="check"><input type="checkbox" checked={settings.syncOnOpen} onChange={(e) => void attempt(() => dispatch({ type: 'settings', settings: { ...settings, syncOnOpen: e.target.checked } }))} /> Umsätze beim Öffnen abrufen</label>
      </section>
      <section>
        <h2>Tresor</h2>
        <div className="row">
          <button onClick={() => void attempt(api.backup, 'Sicherung geschrieben')}>Sicherung anlegen</button>
          <button onClick={() => void attempt(api.lock)}>Jetzt sperren</button>
        </div>
        <p className="muted">Eine Sicherung ist verschlüsselt und lässt sich auf dem Startbildschirm mit dem Passwort öffnen, das heute gilt.</p>
      </section>
      <form onSubmit={(e) => {
        e.preventDefault();
        void attempt(async () => {
          if (passwords.next !== passwords.repeat) throw new Error('Die beiden neuen Passwörter sind verschieden.');
          await api.changePassword(passwords.current, passwords.next);
        }, 'Passwort geändert').then((ok) => ok && setPasswords({ current: '', next: '', repeat: '' }));
      }}>
        <h2>Passwort ändern</h2>
        <Field label="Bisheriges Passwort"><input type="password" value={passwords.current} onChange={(e) => setPasswords({ ...passwords, current: e.target.value })} /></Field>
        <Field label="Neues Passwort" hint="Mindestens 10 Zeichen"><input type="password" value={passwords.next} onChange={(e) => setPasswords({ ...passwords, next: e.target.value })} /></Field>
        <Field label="Neues Passwort wiederholen"><input type="password" value={passwords.repeat} onChange={(e) => setPasswords({ ...passwords, repeat: e.target.value })} /></Field>
        <button disabled={!passwords.current || !passwords.next}>Passwort ändern</button>
      </form>
      {data.accounts.some((a) => a.source.kind === 'demo') && (
        <section>
          <h2>Demodaten</h2>
          <p className="muted">Entfernt die erfundenen Konten. Ohne eigene Konten beginnt der Tresor danach leer.</p>
          <ConfirmButton confirm="Demodaten wirklich entfernen" onConfirm={() => void attempt(() => dispatch({ type: 'demo/remove' }), 'Demodaten entfernt')}>Demodaten entfernen</ConfirmButton>
        </section>
      )}
    </div>
  );
}
