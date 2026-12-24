import { useEffect, useState } from 'react';
import { api, useStore } from './state.tsx';
import { ConfirmButton, Field } from './parts.tsx';

export function SettingsView() {
  const { data, dispatch, attempt } = useStore();
  const [access, setAccess] = useState({ applicationId: '', privateKey: '', redirectUrl: 'https://localhost/honeyhoney' });
  const [savedId, setSavedId] = useState<string>();
  const [checking, setChecking] = useState(false);
  const [productId, setProductId] = useState('');
  const [savedProduct, setSavedProduct] = useState('');
  const [passwords, setPasswords] = useState({ current: '', next: '', repeat: '' });
  useEffect(() => {
    void api.status().then((status) => {
      setProductId(status.fints?.productId ?? '');
      setSavedProduct(status.fints?.productId ?? '');
      if (!status.access) return;
      setAccess({ ...status.access, privateKey: '' });
      setSavedId(status.access.applicationId);
    });
  }, []);
  const { settings } = data;
  return (
    <div className="view scroll settings">
      <header className="head"><h1>Einstellungen</h1></header>
      <form onSubmit={(e) => {
        e.preventDefault();
        setChecking(true);
        void attempt(() => api.setAccess(access), 'Bankzugang geprüft und gespeichert').then((ok) => {
          setChecking(false);
          if (ok) { setSavedId(access.applicationId); setAccess({ ...access, privateKey: '' }); }
        });
      }}>
        <h2>Bankzugang</h2>
        <p className="muted">HoneyHoney spricht über den Dienst Enable Banking mit deinen Banken. Lege dort auf enablebanking.com eine Anwendung für „Production“ an, trage die Rückkehradresse ein und verknüpfe deine eigenen Konten. Die Schlüsseldatei bleibt verschlüsselt im Tresor.</p>
        <Field label="Rückkehradresse" hint="Muss bei Enable Banking genau so eingetragen sein."><input value={access.redirectUrl} spellCheck={false} onChange={(e) => setAccess({ ...access, redirectUrl: e.target.value })} /></Field>
        <Field label="Schlüsseldatei (.pem)" hint={access.privateKey ? 'Datei gelesen' : savedId === access.applicationId && savedId ? 'Gespeichert. Zum Ändern neu wählen.' : 'Lädt dein Browser beim Anlegen der Anwendung herunter.'}>
          <input type="file" accept=".pem" onChange={(e) => {
            const file = e.target.files?.[0];
            // Enable Banking benennt die Datei nach der Anwendungs-ID.
            if (file) void file.text().then((privateKey) => setAccess((a) => ({ ...a, privateKey, applicationId: /^([0-9a-f-]{36})/i.exec(file.name)?.[1] ?? a.applicationId })));
          }} />
        </Field>
        <Field label="Anwendungs-ID"><input value={access.applicationId} spellCheck={false} autoComplete="off" onChange={(e) => setAccess({ ...access, applicationId: e.target.value })} /></Field>
        <button className="primary" disabled={!access.applicationId || (!access.privateKey && savedId !== access.applicationId) || checking}>{checking ? 'Wird geprüft …' : 'Prüfen und speichern'}</button>
      </form>
      <form onSubmit={(e) => {
        e.preventDefault();
        void attempt(() => api.setFints(productId), 'Registrierungsnummer gespeichert').then((ok) => ok && setSavedProduct(productId.trim()));
      }}>
        <h2>Banken direkt verbinden (FinTS)</h2>
        <p className="muted">Viele deutsche Banken lassen sich ohne Zwischendienst verbinden, mit Anmeldename, PIN und TAN. Dafür verlangt die Deutsche Kreditwirtschaft eine kostenlose Registrierung der App. Das Formular findest du auf fints.org unter „Produktregistrierung“. Die Nummer bleibt verschlüsselt im Tresor.</p>
        <Field label="Registrierungsnummer"><input value={productId} spellCheck={false} autoComplete="off" onChange={(e) => setProductId(e.target.value)} /></Field>
        <button disabled={productId.trim() === savedProduct}>Speichern</button>
      </form>
      <section>
        <h2>Verhalten</h2>
        <Field label="Tresor sperren nach">
          <select value={settings.autoLockMinutes} onChange={(e) => void attempt(() => dispatch({ type: 'settings', settings: { ...settings, autoLockMinutes: Number(e.target.value) } }))}>
            <option value={2}>2 Minuten ohne Eingabe</option><option value={10}>10 Minuten ohne Eingabe</option><option value={30}>30 Minuten ohne Eingabe</option><option value={0}>Nur von Hand und mit dem Bildschirm</option>
          </select>
        </Field>
        <label className="check"><input type="checkbox" checked={settings.syncOnOpen} onChange={(e) => void attempt(() => dispatch({ type: 'settings', settings: { ...settings, syncOnOpen: e.target.checked } }))} /> Umsätze beim Öffnen abrufen</label>
        <label className="check"><input type="checkbox" checked={settings.fetchQuotes !== false} onChange={(e) => void attempt(() => dispatch({ type: 'settings', settings: { ...settings, fetchQuotes: e.target.checked } }))} /> Kurse für Wertpapiere automatisch abrufen</label>
        <p className="muted">Die Kurse kommen von Yahoo Finance. Dorthin gehen nur die ISINs oder Kürzel deiner Wertpapiere, keine Stückzahlen und keine Beträge.</p>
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
