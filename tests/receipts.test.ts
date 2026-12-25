import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Receipt, Tx } from '../src/core/types.ts';
import { matchReceipt } from '../src/core/receipts.ts';
import { emptyData, reduce } from '../src/core/store.ts';
import { addBytes, addFromPath, DONE, inbox, moveFromInbox, readInbox, receiptName, release } from '../src/main/receipts.ts';
import { readReceipt, toFacts } from '../src/main/ai.ts';

const tx = (id: string, date: string, cents: number, name: string, purpose = ''): Tx =>
  ({ id, accountId: 'giro', date, valueDate: date, amount: cents, currency: 'EUR', name, purpose, done: false });

/** Ein kleinstes PDF mit einer Zeile Text. */
function pdf(text: string): Uint8Array {
  const stream = `BT /F1 12 Tf 40 700 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = objects.map((o, i) => { const at = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

describe('Belegordner', () => {
  let folder: string;
  beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), 'belege-')); });
  afterEach(() => rm(folder, { recursive: true, force: true }));
  const klang = { date: '2026-03-01', name: 'Klangwolke Musik GmbH' };

  it('zeigt nur neue Belege und keine fremden Dateien', async () => {
    await writeFile(join(folder, 'rechnung.pdf'), 'a');
    await writeFile(join(folder, 'bon.JPG'), 'bb');
    await writeFile(join(folder, '.DS_Store'), 'x');
    await writeFile(join(folder, 'programm.exe'), 'x');
    await mkdir(join(folder, DONE));
    await writeFile(join(folder, DONE, 'alt.pdf'), 'x');
    expect((await inbox(folder)).map((f) => [f.name, f.size, f.type]).sort()).toEqual([['bon.JPG', 2, 'image/jpeg'], ['rechnung.pdf', 1, 'application/pdf']]);
    await expect(inbox(join(folder, 'fehlt'))).rejects.toThrow('nicht erreichbar');
  });

  it('verschiebt einen zugeordneten Beleg nach _zugeordnet und benennt ihn nach dem Umsatz', async () => {
    expect(receiptName('Scan 12.PDF', klang)).toBe('2026-03-01 Klangwolke Musik GmbH Scan 12.pdf');
    expect(receiptName('a/b:c.pdf', { date: '2026-03-01', name: 'A/B' })).toBe('2026-03-01 A B a b c.pdf');
    await writeFile(join(folder, 'rechnung.pdf'), 'eins');
    const first = await moveFromInbox(folder, 'rechnung.pdf', klang);
    expect(first).toBe('2026-03-01 Klangwolke Musik GmbH rechnung.pdf');
    expect(await inbox(folder)).toEqual([]);
    // Ein zweiter Beleg mit demselben Namen überschreibt den ersten nicht.
    await writeFile(join(folder, 'rechnung.pdf'), 'zwei');
    expect(await moveFromInbox(folder, 'rechnung.pdf', klang)).toBe('2026-03-01 Klangwolke Musik GmbH rechnung (2).pdf');
    expect(await readFile(join(folder, DONE, first), 'utf8')).toBe('eins');
    await expect(moveFromInbox(folder, '../x.pdf', klang)).rejects.toThrow('kein Dateiname');
    await expect(moveFromInbox(folder, 'fehlt.pdf', klang)).rejects.toThrow('keine Datei');
  });

  it('kopiert Dateien von außerhalb und verschiebt Dateien aus dem Ordner', async () => {
    const other = await mkdtemp(join(tmpdir(), 'woanders-'));
    await writeFile(join(other, 'quittung.png'), 'bild');
    expect(await addFromPath(folder, join(other, 'quittung.png'), klang)).toBe('2026-03-01 Klangwolke Musik GmbH quittung.png');
    expect(await readdir(other)).toEqual(['quittung.png']);
    await writeFile(join(folder, 'hier.pdf'), 'x');
    await addFromPath(folder, join(folder, 'hier.pdf'), klang);
    expect(await inbox(folder)).toEqual([]);
    await expect(addFromPath(folder, join(other, 'fehlt.pdf'), klang)).rejects.toThrow('keine Datei');
    await writeFile(join(other, 'tool.sh'), 'x');
    await expect(addFromPath(folder, join(other, 'tool.sh'), klang)).rejects.toThrow('Als Beleg gehen');
    expect(await addBytes(folder, 'foto.jpg', new Uint8Array([1, 2]), klang)).toBe('2026-03-01 Klangwolke Musik GmbH foto.jpg');
    await rm(other, { recursive: true });
  });

  it('legt einen gelösten Beleg zurück zu den neuen', async () => {
    await writeFile(join(folder, 'rechnung.pdf'), 'eins');
    const file = await moveFromInbox(folder, 'rechnung.pdf', klang);
    await release(folder, file);
    expect((await inbox(folder)).map((f) => f.name)).toEqual([file]);
    await release(folder, file);
    expect((await readInbox(folder, file)).bytes.toString()).toBe('eins');
    await expect(readInbox(folder, '../../etc/passwd')).rejects.toThrow('kein Dateiname');
  });
});

describe('Beleg und Umsatz', () => {
  const list = [
    tx('a', '2026-03-03', -1299, 'Klangwolke Musik', 'Abo März'), tx('b', '2026-03-05', -1299, 'Supermarkt Nord'), tx('c', '2026-01-03', -1299, 'Klangwolke Musik', 'Abo Januar'),
    tx('d', '2026-03-10', -45000, 'Werkstatt Morgenrot GmbH', 'RE-2026-118'), tx('e', '2026-03-11', -45000, 'Werkstatt Morgenrot GmbH', 'RE-2026-119'), tx('f', '2026-03-12', -8900, 'Stadtwerke'),
  ];
  const none: Receipt[] = [];

  it('ordnet nur zu, wenn Betrag und Zeitraum passen und die Wahl eindeutig ist', () => {
    expect(matchReceipt({ amount: 8900, date: '2026-03-01' }, list, none)).toMatchObject({ tx: { id: 'f' }, why: 'Der einzige Umsatz mit diesem Betrag im Zeitraum.' });
    expect(matchReceipt({ amount: 1299, date: '2026-03-01', issuer: 'Klangwolke Musik GmbH' }, list, none)).toMatchObject({ tx: { id: 'a' }, why: 'Betrag und Name stimmen.' });
    expect(matchReceipt({ amount: 45000, date: '2026-03-08', issuer: 'Werkstatt Morgenrot', number: 'RE-2026-119' }, list, none)).toMatchObject({ tx: { id: 'e' }, why: 'Betrag und Belegnummer stimmen.' });
    expect(matchReceipt({ amount: 45000, date: '2026-03-08', issuer: 'Werkstatt Morgenrot' }, list, none).tx).toBeUndefined();
    expect(matchReceipt({ amount: 1299, date: '2026-03-01' }, list, none).why).toContain('2 Umsätze');
    expect(matchReceipt({ amount: 777, date: '2026-03-01' }, list, none).why).toContain('Kein Umsatz');
    expect(matchReceipt({ date: '2026-03-01' }, list, none).why).toContain('kein Betrag');
    expect(matchReceipt({ amount: 8900, date: '2025-06-01' }, list, none).tx).toBeUndefined();
    expect(matchReceipt({ amount: 8900, currency: 'USD', date: '2026-03-01' }, list, none).why).toContain('fremder Währung');
  });

  it('nimmt keinen Umsatz, der schon einen Beleg hat, und ohne Datum nur mit passendem Namen', () => {
    const taken: Receipt[] = [{ id: 'r', txId: 'f', file: 'x.pdf', addedAt: '', by: 'hand' }];
    expect(matchReceipt({ amount: 8900, date: '2026-03-01' }, list, taken).tx).toBeUndefined();
    expect(matchReceipt({ amount: 45000, date: '2026-03-08', issuer: 'Werkstatt Morgenrot' }, list, [{ ...taken[0]!, txId: 'd' }])).toMatchObject({ tx: { id: 'e' } });
    expect(matchReceipt({ amount: 8900 }, list, none).tx).toBeUndefined();
    expect(matchReceipt({ amount: 8900, issuer: 'Stadtwerke' }, list, none)).toMatchObject({ tx: { id: 'f' } });
  });

  it('merkt Belege am Umsatz', () => {
    let data = { ...emptyData(), transactions: list };
    const receipt: Receipt = { id: 'r1', txId: 'a', file: 'a.pdf', addedAt: '2026-03-04T10:00:00Z', by: 'ki' };
    data = reduce(data, { type: 'receipt/add', receipt });
    data = reduce(data, { type: 'receipt/add', receipt: { ...receipt, id: 'r2' } });
    data = reduce(data, { type: 'receipt/add', receipt: { ...receipt, id: 'r3', file: 'b.pdf', txId: 'fehlt' } });
    expect(data.receipts).toEqual([receipt]);
    expect(reduce(data, { type: 'receipt/remove', id: 'r1' }).receipts).toEqual([]);
  });
});

describe('KI liest Belege', () => {
  let server: Server;
  let base: string;
  let seen: { url?: string; headers: Record<string, unknown>; body: any }[];
  let answer: (path: string) => { status: number; body: unknown };
  beforeEach(async () => {
    seen = [];
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        seen.push({ url: req.url, headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString() || '{}') });
        const { status, body } = answer(req.url ?? '');
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => server.close());
  const claude = (text: string, stop = 'end_turn') => ({ status: 200, body: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text }], stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  const facts = '{"betrag":12.99,"waehrung":"EUR","datum":"2026-03-01","aussteller":"Klangwolke Musik GmbH","nummer":"KW-77"}';

  it('prüft, was das Modell antwortet', () => {
    expect(toFacts(facts)).toEqual({ amount: 1299, currency: 'EUR', date: '2026-03-01', issuer: 'Klangwolke Musik GmbH', number: 'KW-77' });
    expect(toFacts('Hier ist es:\n```json\n{"betrag":"-1.234,5","datum":"01.03.2026","waehrung":"Euro","aussteller":" ","nummer":null}\n```')).toEqual({ amount: undefined, currency: undefined, date: undefined, issuer: undefined, number: undefined });
    expect(toFacts({ betrag: -45, waehrung: 'eur', datum: '2026-02-30', aussteller: 'X', nummer: 7 })).toMatchObject({ amount: 4500, currency: 'EUR', issuer: 'X', number: undefined });
    expect(() => toFacts('Das kann ich nicht.')).toThrow('nichts Verwertbares');
  });

  it('schickt ein PDF an Claude und liest die Antwort', async () => {
    answer = () => claude(facts);
    const bytes = pdf('Rechnung KW-77');
    expect(await readReceipt({ kind: 'anthropic', model: 'claude-opus-5-6', key: 'sk-test' }, { name: 'r.pdf', type: 'application/pdf', bytes }, base)).toMatchObject({ amount: 1299, number: 'KW-77' });
    const [request] = seen;
    expect(request!.url).toContain('/v1/messages');
    expect(request!.headers.authorization ?? request!.headers['x-api-key']).toContain('sk-test');
    expect(request!.body).toMatchObject({ model: 'claude-opus-5-6', fallbacks: 'default', output_config: { effort: 'low', format: { type: 'json_schema' } } });
    expect(request!.body.messages[0].content[0]).toEqual({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: Buffer.from(bytes).toString('base64') } });
    await readReceipt({ kind: 'anthropic', model: 'm', key: 'k' }, { name: 'b.png', type: 'image/png', bytes: new Uint8Array([1]) }, base);
    expect(seen[1]!.body.messages[0].content[0]).toMatchObject({ type: 'image', source: { media_type: 'image/png' } });
  });

  it('meldet verständlich, wenn Claude nicht antwortet wie erhofft', async () => {
    const file = { name: 'r.pdf', type: 'application/pdf', bytes: pdf('x') };
    await expect(readReceipt({ kind: 'anthropic', model: 'm' }, file, base)).rejects.toThrow('noch kein KI-Schlüssel');
    answer = () => ({ status: 401, body: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } });
    await expect(readReceipt({ kind: 'anthropic', model: 'm', key: 'falsch' }, file, base)).rejects.toThrow('Der KI-Schlüssel ist ungültig.');
    answer = () => claude('', 'refusal');
    await expect(readReceipt({ kind: 'anthropic', model: 'm', key: 'k' }, file, base)).rejects.toThrow('abgelehnt');
    answer = () => claude('{"betrag":', 'max_tokens');
    await expect(readReceipt({ kind: 'anthropic', model: 'm', key: 'k' }, file, base)).rejects.toThrow('keine vollständige Antwort');
  });

  it('gibt einem lokalen Modell den Text eines PDF und Bilder als Bild', async () => {
    answer = () => ({ status: 200, body: { choices: [{ message: { content: facts } }] } });
    const local = { kind: 'lokal' as const, model: 'llama3.2-vision', url: `${base}/v1/` };
    expect(await readReceipt(local, { name: 'r.pdf', type: 'application/pdf', bytes: pdf('Rechnung KW-77 Klangwolke Musik GmbH 12,99 EUR') })).toMatchObject({ amount: 1299 });
    expect(seen[0]!.url).toBe('/v1/chat/completions');
    expect(seen[0]!.body).toMatchObject({ model: 'llama3.2-vision', response_format: { type: 'json_object' } });
    expect(seen[0]!.body.messages[1].content).toContain('Rechnung KW-77 Klangwolke Musik GmbH 12,99 EUR');
    await readReceipt(local, { name: 'b.jpg', type: 'image/jpeg', bytes: new Uint8Array([1, 2, 3]) });
    expect(seen[1]!.body.messages[1].content[1]).toEqual({ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AQID' } });
    await expect(readReceipt(local, { name: 'scan.pdf', type: 'application/pdf', bytes: pdf('') })).rejects.toThrow('keinen lesbaren Text');
    answer = () => ({ status: 404, body: { error: 'model not found' } });
    await expect(readReceipt(local, { name: 'b.jpg', type: 'image/jpeg', bytes: new Uint8Array([1]) })).rejects.toThrow('Gibt es das Modell');
    await expect(readReceipt({ ...local, url: 'http://127.0.0.1:1/v1' }, { name: 'b.jpg', type: 'image/jpeg', bytes: new Uint8Array([1]) })).rejects.toThrow('antwortet nicht');
  });
});
