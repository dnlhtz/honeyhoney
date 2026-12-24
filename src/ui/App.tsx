import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { Data } from '../core/types.ts';
import { api, StoreProvider } from './state.tsx';
import { Field } from './parts.tsx';
import { Shell } from './Shell.tsx';

export function App() {
  const [data, setData] = useState<Data>();
  const [mode, setMode] = useState<'fehlt' | 'gesperrt'>();
  const showLock = useCallback(() => {
    setData(undefined);
    void api.status().then((s) => setMode(s.vault === 'fehlt' ? 'fehlt' : 'gesperrt'));
  }, []);
  useEffect(showLock, [showLock]);
  useEffect(() => api.onLocked(showLock), [showLock]);
  if (data) return <StoreProvider initial={data}><Shell /></StoreProvider>;
  return mode ? <Gate key={mode} mode={mode} onOpen={setData} /> : null;
}

function Gate({ mode, onOpen }: { mode: 'fehlt' | 'gesperrt'; onOpen(data: Data): void }) {
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const isNew = mode === 'fehlt';

  const run = async (work: () => Promise<Data | undefined>) => {
    setBusy(true);
    setError(undefined);
    try {
      const data = await work();
      if (data) return onOpen(data);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (isNew && password !== repeat) return setError('Die beiden Passwörter sind verschieden.');
    void run(() => (isNew ? api.create(password) : api.unlock(password)));
  };
  return (
    <div className="gate">
      <form onSubmit={submit}>
        <Mark />
        <h1>{isNew ? 'Lege deinen Tresor an' : 'Tresor öffnen'}</h1>
        {isNew && <p>Alle Konten und Umsätze liegen verschlüsselt auf diesem Rechner. Ohne das Passwort kommt niemand daran, auch du nicht. Es lässt sich nicht zurücksetzen.</p>}
        <Field label="Passwort" hint={isNew ? 'Mindestens 10 Zeichen' : undefined}>
          <input type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" />
        </Field>
        {isNew && (
          <Field label="Passwort wiederholen">
            <input type="password" value={repeat} onChange={(e) => setRepeat(e.target.value)} autoComplete="off" />
          </Field>
        )}
        {error && <p className="problem" role="alert">{error}</p>}
        <button className="primary" disabled={busy || !password}>{busy ? 'Einen Moment …' : isNew ? 'Tresor anlegen' : 'Öffnen'}</button>
        <button type="button" className="quiet" disabled={busy || !password} title="Gib zuerst das Passwort der Sicherung ein" onClick={() => void run(() => api.restore(password))}>
          Sicherung mit diesem Passwort öffnen
        </button>
      </form>
    </div>
  );
}

/** Bildmarke: ein Tropfen, der sich füllt. */
export function Mark() {
  return (
    <svg className="mark" viewBox="0 0 40 48" aria-hidden="true">
      <path d="M20 2C20 2 4 20 4 30a16 16 0 0 0 32 0C36 20 20 2 20 2Z" fill="var(--honey)" />
      <path d="M8 31c4-3 8 3 12 0s8 3 12 0a12 12 0 0 1-24 0Z" fill="var(--plum)" />
    </svg>
  );
}
