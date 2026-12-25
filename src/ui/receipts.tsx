import { useCallback, useEffect, useState } from 'react';
import type { Tx } from '../core/types.ts';
import type { MatchResult, ReceiptSource, Status } from '../main/api.ts';
import type { InboxFile } from '../main/receipts.ts';
import { formatDate, formatMoney } from '../core/format.ts';
import { api, useStore } from './state.tsx';
import { ConfirmButton, Dialog, Empty, Field, Money } from './parts.tsx';
import { Icon } from './icons.tsx';

const MODELS = { anthropic: 'claude-opus-5-6', lokal: 'llama3.2-vision' } as const;
const LOCAL_URL = 'http://localhost:11434/v1';
const BY = { hand: 'von Hand', ki: 'von der KI', assistent: 'vom Assistenten' } as const;
const size = (bytes: number): string => (bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`);

/** Woher eine Datei kommt, die auf das Fenster gezogen oder ausgewählt wurde. Ohne Pfad geht ihr Inhalt mit. */
export async function sourceOf(file: File): Promise<ReceiptSource> {
  const path = api.pathOf(file);
  return path ? { path } : { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
}

export function Receipts({ onOpen }: { onOpen(query: string): void }) {
  const { data, attempt } = useStore();
  const folder = data.settings.receiptFolder;
  const [files, setFiles] = useState<InboxFile[]>([]);
  const [results, setResults] = useState<Record<string, MatchResult | { file: string; why: string; failed: true }>>({});
  const [progress, setProgress] = useState<{ done: number; total: number }>();
  const [assigning, setAssigning] = useState<InboxFile>();
  const [setup, setSetup] = useState(false);
  const [hasKey, setHasKey] = useState(false);
  const ai = data.settings.ai;
  const ready = !!ai && (ai.kind === 'lokal' || hasKey);

  const refresh = useCallback(() => void attempt(async () => setFiles(await api.receiptInbox())), [attempt]);
  useEffect(() => {
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [refresh, folder, data.receipts.length]);
  useEffect(() => void api.status().then((s: Status) => setHasKey(!!s.aiKey)), [setup]);

  const choose = () => void attempt(() => api.chooseReceiptFolder());
  const matchAll = async () => {
    const list = files;
    setResults({});
    for (const [i, file] of list.entries()) {
      setProgress({ done: i, total: list.length });
      try {
        const result = await api.matchReceipt(file.name);
        setResults((r) => ({ ...r, [file.name]: result }));
      } catch (e) {
        setResults((r) => ({ ...r, [file.name]: { file: file.name, why: (e as Error).message, failed: true } }));
        // Fehlt die Einrichtung oder ist der Schlüssel falsch, scheitert jeder weitere Beleg genauso.
        if (/Schlüssel|antwortet nicht|nicht erreichbar|Stelle zuerst/.test((e as Error).message)) break;
      }
    }
    setProgress(undefined);
    refresh();
  };

  const txs = new Map(data.transactions.map((t) => [t.id, t]));
  const assigned = data.receipts.toSorted((a, b) => b.addedAt.localeCompare(a.addedAt));
  const done = Object.values(results).filter((r) => 'txId' in r && r.txId);

  if (!folder) {
    return (
      <div className="view scroll">
        <header className="head"><h1>Belege</h1></header>
        <Empty title="Noch kein Belegordner">
          <p>Wähle einen Ordner auf diesem Rechner. Was du dort ablegst, erscheint hier als neuer Beleg. Hängt ein Beleg an einem Umsatz, wandert die Datei in den Unterordner „_zugeordnet“.</p>
          <button className="primary" onClick={choose}><Icon name="folder_open" />Belegordner wählen</button>
        </Empty>
      </div>
    );
  }
  return (
    <div className="view scroll">
      <header className="head">
        <h1>Belege</h1>
        <div className="row">
          <button onClick={() => setSetup(true)}><Icon name="wand_stars" />KI einrichten</button>
          <button onClick={() => void attempt(() => api.openReceiptFolder())}><Icon name="folder_open" />Ordner öffnen</button>
        </div>
      </header>
      <p className="muted">Belegordner: {folder} <button className="link" onClick={choose}>Anderen Ordner wählen</button></p>

      <section aria-label="Neue Belege">
        <div className="row">
          <h2>Neue Belege</h2>
          <button onClick={refresh}><Icon name="refresh" />Aktualisieren</button>
          {files.length > 0 && (
            <button className="primary" disabled={!!progress} onClick={() => (ready ? void matchAll() : setSetup(true))}>
              <Icon name="wand_stars" />{progress ? `KI liest Beleg ${progress.done + 1} von ${progress.total}` : 'Mit KI zuordnen'}
            </button>
          )}
        </div>
        {done.length > 0 && !progress && <p className="sentence" role="status">Die KI hat {done.length === 1 ? 'einen Beleg' : `${done.length} Belege`} zugeordnet.</p>}
        {!files.length ? (
          <p className="muted">Im Ordner liegt nichts Neues. Lege Rechnungen und Quittungen als PDF oder Bild hinein, oder ziehe eine Datei in der Umsatzliste direkt auf einen Umsatz.</p>
        ) : (
          <table className="subs receipts">
            <tbody>
              {files.map((f) => {
                const r = results[f.name];
                return (
                  <tr key={f.name}>
                    <td><strong>{f.name}</strong><small>{size(f.size)}, abgelegt am {formatDate(f.modified.slice(0, 10))}</small>
                      {r && <small className={'failed' in r ? 'problem' : undefined} role="status">{'facts' in r && r.facts ? `Gelesen: ${[r.facts.issuer, r.facts.amount !== undefined ? formatMoney(r.facts.amount, r.facts.currency ?? 'EUR') : undefined, r.facts.date && formatDate(r.facts.date)].filter(Boolean).join(', ') || 'nichts Verwertbares'}. ` : ''}{r.why}</small>}
                    </td>
                    <td className="num"><button disabled={!!progress} onClick={() => setAssigning(f)}><Icon name="link" />Zuordnen</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {Object.values(results).filter((r) => 'txId' in r && r.txId).map((r) => {
          const tx = 'txId' in r ? txs.get(r.txId!) : undefined;
          return <p key={r.file} className="muted" role="status"><Icon name="check_circle" />{r.file} hängt jetzt an {tx ? <button className="link" onClick={() => onOpen(tx.name)}>{tx.name}, {formatMoney(tx.amount, tx.currency)} vom {formatDate(tx.date)}</button> : 'einem Umsatz'}. {r.why}</p>;
        })}
      </section>

      {assigned.length > 0 && (
        <section aria-label="Zugeordnete Belege">
          <h2>Zugeordnet</h2>
          <table className="subs receipts">
            <tbody>
              {assigned.slice(0, 100).map((r) => {
                const tx = txs.get(r.txId);
                return (
                  <tr key={r.id}>
                    <td><button className="link" onClick={() => void attempt(() => api.openReceipt(r.id))}><Icon name="attach_file" />{r.file}</button>
                      <small>{tx ? <>{tx.name}, {formatDate(tx.date)}</> : 'Der Umsatz ist gelöscht.'}, {BY[r.by]} zugeordnet</small></td>
                    <td className="num">{tx && <Money cents={tx.amount} currency={tx.currency} tone />}</td>
                    <td className="num"><ConfirmButton confirm="Zuordnung lösen" onConfirm={() => void attempt(() => api.removeReceipt(r.id), 'Der Beleg liegt wieder bei den neuen')}><Icon name="undo" />Lösen</ConfirmButton></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}
      {assigning && <AssignDialog file={assigning} onClose={() => { setAssigning(undefined); refresh(); }} />}
      {setup && <AiDialog hasKey={hasKey} onClose={() => setSetup(false)} />}
    </div>
  );
}

function AssignDialog({ file, onClose }: { file: InboxFile; onClose(): void }) {
  const { data, attempt } = useStore();
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<Tx>();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const accounts = new Map(data.accounts.map((a) => [a.id, a.name]));
  const candidates = data.transactions
    .filter((t) => words.every((w) => `${t.name} ${t.purpose} ${formatMoney(t.amount, t.currency)}`.toLowerCase().includes(w)))
    .toSorted((a, b) => b.date.localeCompare(a.date)).slice(0, 40);
  return (
    <Dialog title={`„${file.name}“ zuordnen`} onClose={onClose} wide>
      <Field label="Umsätze durchsuchen"><input autoFocus type="search" value={query} placeholder="Name, Zweck oder Betrag" onChange={(e) => { setQuery(e.target.value); setPicked(undefined); }} /></Field>
      <ul className="plain pick" role="listbox" aria-label="Umsätze">
        {candidates.map((t) => (
          <li key={t.id} role="option" aria-selected={picked?.id === t.id} onClick={() => setPicked(t)}>
            <span>{formatDate(t.date)}</span>
            <span className="who"><strong>{t.name || 'Ohne Namen'}</strong><small>{[t.purpose, accounts.get(t.accountId)].filter(Boolean).join(', ')}</small></span>
            <Money cents={t.amount} currency={t.currency} tone />
          </li>
        ))}
      </ul>
      <footer>
        <button className="primary" disabled={!picked} onClick={() => void attempt(() => api.attachReceipt(picked!.id, { inbox: file.name }), 'Beleg zugeordnet').then((ok) => ok && onClose())}><Icon name="check" />Beleg anhängen</button>
      </footer>
    </Dialog>
  );
}

function AiDialog({ hasKey, onClose }: { hasKey: boolean; onClose(): void }) {
  const { data, attempt } = useStore();
  const saved = data.settings.ai;
  const [kind, setKind] = useState<'anthropic' | 'lokal'>(saved?.kind ?? 'anthropic');
  const [model, setModel] = useState(saved?.model ?? MODELS.anthropic);
  const [url, setUrl] = useState(saved?.url ?? LOCAL_URL);
  const [key, setKey] = useState('');
  const change = (next: typeof kind) => {
    setKind(next);
    setModel(saved?.kind === next ? saved.model : MODELS[next]);
  };
  const missing = kind === 'anthropic' && !key.trim() && !hasKey;
  return (
    <Dialog title="KI für Belege" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void attempt(() => api.setAi({ kind, model, url: kind === 'lokal' ? url : undefined, key: key.trim() ? key : undefined }), 'Gespeichert').then((ok) => ok && onClose()); }}>
        <Field label="Wer liest die Belege">
          <select value={kind} onChange={(e) => change(e.target.value as typeof kind)}>
            <option value="anthropic">Claude mit eigenem Schlüssel</option>
            <option value="lokal">Lokales Modell auf diesem Rechner</option>
          </select>
        </Field>
        {kind === 'anthropic' ? (
          <>
            <Field label="Schlüssel für die Claude-API" hint={hasKey ? 'Ein Schlüssel ist gespeichert. Lass das Feld leer, um ihn zu behalten.' : 'Den Schlüssel legst du in der Claude Console an. Er bleibt verschlüsselt im Tresor.'}>
              <input type="password" autoComplete="off" value={key} placeholder={hasKey ? 'gespeichert' : 'sk-ant-…'} onChange={(e) => setKey(e.target.value)} />
            </Field>
            <Field label="Modell"><input value={model} onChange={(e) => setModel(e.target.value)} /></Field>
            <p className="muted">Der Inhalt jedes Belegs geht zum Lesen an Anthropic und wird über deinen Schlüssel abgerechnet. Deine Umsätze verlassen den Rechner nicht: Die App sucht den passenden Umsatz selbst.</p>
          </>
        ) : (
          <>
            <Field label="Adresse der Schnittstelle" hint="Eine OpenAI-artige Schnittstelle, wie sie Ollama und LM Studio anbieten."><input value={url} onChange={(e) => setUrl(e.target.value)} /></Field>
            <Field label="Modell" hint="Für Fotos und Scans braucht es ein Modell, das Bilder lesen kann. Von PDF bekommt es nur den Text."><input value={model} onChange={(e) => setModel(e.target.value)} /></Field>
            <Field label="Schlüssel (nur wenn der Server einen verlangt)"><input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} /></Field>
            <p className="muted">Belege und Umsätze bleiben auf diesem Rechner.</p>
          </>
        )}
        <footer><button className="primary" disabled={missing || !model.trim()}><Icon name="check" />Speichern</button></footer>
      </form>
    </Dialog>
  );
}
