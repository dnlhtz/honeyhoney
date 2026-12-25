import { useEffect, useRef, useState } from 'react';
import type { Statement } from '../core/types.ts';
import { formatDate } from '../core/format.ts';
import { isoDate } from '../core/dates.ts';
import { api, newId, useStore } from './state.tsx';
import { ConfirmButton, Dialog, Empty } from './parts.tsx';
import { Icon } from './icons.tsx';

export function Statements() {
  const { data, dispatch, attempt } = useStore();
  const [accountId, setAccountId] = useState(data.accounts[0]?.id ?? '');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<{ statement: Statement; url: string }>();
  const input = useRef<HTMLInputElement>(null);
  const names = new Map(data.accounts.map((a) => [a.id, a.name]));
  useEffect(() => () => { if (open) URL.revokeObjectURL(open.url); }, [open]);

  const add = (files: Iterable<File>) => void attempt(async () => {
    for (const file of files) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-') throw new Error(`„${file.name}“ ist kein PDF.`);
      const id = newId();
      await api.addStatement(id, bytes);
      await dispatch({ type: 'statement/add', statement: { id, accountId, name: file.name.replace(/\.pdf$/i, ''), date: isoDate(new Date(file.lastModified)), size: bytes.length } });
    }
  }, 'Verschlüsselt abgelegt');
  const show = (statement: Statement) => void attempt(async () => {
    const bytes = await api.readStatement(statement.id);
    setOpen({ statement, url: URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/pdf' })) });
  });
  const rows = data.statements.filter((s) => `${s.name} ${names.get(s.accountId)}`.toLowerCase().includes(query.toLowerCase())).sort((a, b) => b.date.localeCompare(a.date));
  return (
    <div className="view scroll" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); add([...e.dataTransfer.files]); }}>
      <header className="head">
        <h1>Kontoauszüge</h1>
        <div className="tools">
          <select aria-label="Ablegen bei" value={accountId} onChange={(e) => setAccountId(e.target.value)}>{data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
          <button onClick={() => input.current?.click()}><Icon name="upload_file" />PDF ablegen</button>
          <input ref={input} type="file" hidden multiple accept="application/pdf" data-testid="pdf" onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ''; add(files); }} />
        </div>
      </header>
      {!data.statements.length ? <Empty title="Noch keine Auszüge"><p>Zieh PDFs deiner Bank hierher. Sie werden verschlüsselt im Tresor abgelegt.</p></Empty> : (
        <>
          <input type="search" aria-label="Auszüge durchsuchen" placeholder="Nach Name oder Konto suchen" value={query} onChange={(e) => setQuery(e.target.value)} />
          <table>
            <thead><tr><th>Name</th><th>Konto</th><th>Datum</th><th /></tr></thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.id}>
                  <td><button className="link strong" onClick={() => show(s)}>{s.name}</button></td><td>{names.get(s.accountId)}</td><td>{formatDate(s.date)}</td>
                  <td className="num"><ConfirmButton confirm="Wirklich löschen" onConfirm={() => void attempt(() => api.deleteStatement(s.id))}><Icon name="delete" />Löschen</ConfirmButton></td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {open && <Dialog title={open.statement.name} onClose={() => setOpen(undefined)} wide><iframe className="pdf" title={open.statement.name} src={open.url} /></Dialog>}
    </div>
  );
}
