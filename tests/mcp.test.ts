import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Data } from '../src/core/types.ts';
import { emptyData, reduce } from '../src/core/store.ts';
import { TOOLS, handle, type Host } from '../src/mcp/server.ts';
import { startMcp } from '../src/mcp/http.ts';

let data: Data | undefined;
let server: Server;
let url: string;
const host: Host = {
  version: '1.0',
  data: () => { if (!data) throw new Error('Der Tresor ist gesperrt.'); return data; },
  dispatch: async (action) => { data = reduce(data!, action); },
  receipts: {
    inbox: async () => [{ name: 'rechnung.pdf', size: 1200, modified: '2026-03-05T10:00:00.000Z', type: 'application/pdf' }, { name: 'bon.png', size: 300, modified: '2026-03-04T10:00:00.000Z', type: 'image/png' }],
    read: async (name) => {
      if (name === 'bon.png') return { type: 'image/png', bytes: new Uint8Array([1, 2, 3]) };
      if (name === 'rechnung.pdf') return { type: 'application/pdf', bytes: new Uint8Array([37, 80, 68, 70]) };
      throw new Error(`Im Belegordner liegt keine Datei „${name}“.`);
    },
    attach: async (name, txId) => {
      await host.dispatch({ type: 'receipt/add', receipt: { id: `r-${name}`, txId, file: `neu ${name}`, addedAt: '2026-03-05T10:00:00.000Z', by: 'assistent' } });
      return `neu ${name}`;
    },
  },
};
const tx = (id: string, date: string, cents: number, name: string, purpose = '') =>
  ({ id, accountId: 'giro', date, valueDate: date, amount: cents, currency: 'EUR', name, purpose, done: false });

beforeEach(async () => {
  data = {
    ...emptyData(),
    accounts: [{ id: 'giro', name: 'Giro', bankName: 'Bank', type: 'giro', currency: 'EUR', group: 'Alltag', inTotal: true, balance: 100000, source: { kind: 'demo' } }],
    categories: [
      { id: 'essen', name: 'Essen', color: 0, inReports: true }, { id: 'baecker', name: 'Bäcker', parentId: 'essen', color: 0, inReports: true },
      { id: 'wohnen', name: 'Wohnen', color: 1, inReports: true },
    ],
    transactions: [tx('a', '2026-03-01', -450, 'Bäckerei Krume', 'Brötchen'), tx('b', '2026-03-02', -90000, 'Hausverwaltung', 'Miete März'), tx('c', '2026-03-03', -1299, 'Supermarkt Nord'), tx('d', '2026-03-04', 250000, 'Arbeitgeber', 'Gehalt')],
    payments: [{ id: 'p', kind: 'ueberweisung', accountId: 'giro', instant: false, orders: [{ name: 'Geheim', iban: 'DE89370400440532013000', amount: 100, purpose: '' }], createdAt: '2026-03-01', status: 'entwurf' }],
  };
  server = await startMcp(host, () => 'kennwort', 0);
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
});
afterEach(() => server.close());

let next = 1;
const post = (body: unknown, headers: Record<string, string> = { Authorization: 'Bearer kennwort' }, to = url) =>
  fetch(to, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
async function call(name: string, args: object = {}): Promise<any> {
  const res = await post({ jsonrpc: '2.0', id: next++, method: 'tools/call', params: { name, arguments: args } });
  const { result } = await res.json() as { result: { isError?: boolean; content: { text: string }[] } };
  if (result.isError) throw new Error(result.content[0]!.text);
  return JSON.parse(result.content[0]!.text);
}

describe('MCP', () => {
  it('lässt nur mit Kennwort und nicht aus Webseiten herein', async () => {
    expect((await post({}, {})).status).toBe(401);
    expect((await post({}, { Authorization: 'Bearer falsch' })).status).toBe(401);
    expect((await post({}, { Authorization: 'Bearer kennwort', Origin: 'https://boese.example' })).status).toBe(403);
    expect((await post({}, undefined, url.replace('/mcp', '/anders'))).status).toBe(404);
    expect((await fetch(url, { headers: { Authorization: 'Bearer kennwort' } })).status).toBe(405);
    expect((await post('{kaputt')).status).toBe(400);
    expect((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
  });

  it('meldet sich an und bietet keine Werkzeuge für Zahlungen', async () => {
    const init = await (await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } })).json() as any;
    expect(init.result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'honeyhoney' } });
    expect((await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '1999-01-01' } }, host) as any).result.protocolVersion).toBe('2025-11-25');
    const { result } = await (await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json() as any;
    const names = result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(Object.keys(TOOLS));
    expect(names.filter((n: string) => /zahl|ueberweis|send|bank|einstell|loesch/.test(n))).toEqual(['regel_loeschen']);
    expect(result.tools.every((t: any) => t.inputSchema.type === 'object' && t.description)).toBe(true);
    expect(await (await post({ jsonrpc: '2.0', id: 3, method: 'gibtsnicht' })).json()).toMatchObject({ error: { code: -32601 } });
    expect(await (await post({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'constructor' } })).json()).toMatchObject({ error: { code: -32602 } });
  });

  it('sucht, kategorisiert und legt Regeln an', async () => {
    expect(await call('konten_auflisten')).toMatchObject([{ id: 'giro', name: 'Giro', stand: 1000 }]);
    expect((await call('kategorien_auflisten')).map((c: any) => c.pfad)).toEqual(['Essen', 'Essen / Bäcker', 'Wohnen']);
    const open = await call('umsaetze_suchen', { ohneKategorie: true, anzahl: 2 });
    expect(open).toMatchObject({ treffer: 4, summe: 1582.51, umsaetze: [{ id: 'd', betrag: 2500, konto: 'Giro' }, { id: 'c', betrag: -12.99 }] });
    expect((await call('umsaetze_suchen', { suche: 'miete >100', von: '2026-03-02', bis: '2026-03-02' })).umsaetze.map((t: any) => t.id)).toEqual(['b']);

    expect(await call('umsaetze_kategorisieren', { zuordnungen: [{ umsatzIds: ['a'], kategorieId: 'baecker' }, { umsatzIds: ['b'], kategorieId: 'wohnen' }] })).toEqual({ geaendert: 2 });
    expect((await call('umsaetze_suchen', { kategorieId: 'essen' })).umsaetze).toMatchObject([{ id: 'a', kategorie: 'Essen / Bäcker', zugeordnetVon: 'hand' }]);
    // Ein Fehler in einer Zuordnung ändert gar nichts.
    await expect(call('umsaetze_kategorisieren', { zuordnungen: [{ umsatzIds: ['c'], kategorieId: 'essen' }, { umsatzIds: ['x'], kategorieId: 'essen' }] })).rejects.toThrow('Diese Umsätze gibt es nicht: x');
    await expect(call('umsaetze_kategorisieren', { zuordnungen: [{ umsatzIds: ['c'], kategorieId: 'nix' }] })).rejects.toThrow('gibt es nicht');
    expect(data!.transactions.find((t) => t.id === 'c')!.categoryId).toBeUndefined();

    const { id: markt } = await call('kategorie_anlegen', { name: 'Supermarkt', ueberId: 'essen' });
    await expect(call('kategorie_anlegen', { name: 'supermarkt', ueberId: 'essen' })).rejects.toThrow('schon');
    const rule = await call('regel_anlegen', { kategorieId: markt, bedingungen: [{ feld: 'name', vergleich: 'enthaelt', wert: 'supermarkt' }] });
    expect(rule.umsaetzeInKategorie).toBe(1);
    expect(await call('regeln_auflisten')).toMatchObject([{ id: rule.id, kategorie: 'Essen / Supermarkt', modus: 'alle', bedingungen: [{ feld: 'name', vergleich: 'enthaelt', wert: 'supermarkt' }] }]);
    await expect(call('regel_anlegen', { kategorieId: markt, bedingungen: [{ feld: 'name', vergleich: 'regex', wert: '(' }] })).rejects.toThrow();
    expect(await call('auswertung_nach_kategorie', { von: '2026-03-01', bis: '2026-03-31' })).toMatchObject({ summe: 917.49, kategorien: [{ kategorie: 'Wohnen', betrag: 900 }, { kategorie: 'Essen', betrag: 17.49, darin: [{ kategorie: 'Supermarkt', betrag: 12.99 }, { kategorie: 'Bäcker', betrag: 4.5 }] }] });
    await call('regel_loeschen', { regelId: rule.id });
    expect(data!.transactions.find((t) => t.id === 'c')!.categoryId).toBeUndefined();

    await call('notiz_setzen', { umsatzIds: ['d'], notiz: ' Dezember ' });
    expect(data!.transactions.find((t) => t.id === 'd')!.note).toBe('Dezember');
    await call('umsaetze_regeln_ueberlassen', { umsatzIds: ['a'] });
    expect(data!.transactions.find((t) => t.id === 'a')!.categoryId).toBeUndefined();
    expect(await call('depot_abfragen')).toEqual({ positionen: [], bestandLautBank: [] });
    // Der Zahlungsentwurf ist unberührt und über keinen Weg zu sehen.
    expect(data!.payments).toHaveLength(1);
    expect(JSON.stringify(await call('umsaetze_suchen', {}))).not.toContain('Geheim');
  });

  it('gibt bei gesperrtem Tresor nichts heraus', async () => {
    data = undefined;
    await expect(call('konten_auflisten')).rejects.toThrow('Der Tresor ist gesperrt.');
  });
});

describe('Belege über MCP', () => {
  it('listet neue Belege, liest sie und hängt sie an einen Umsatz', async () => {
    expect(await call('belege_auflisten')).toEqual({ neu: [{ datei: 'rechnung.pdf', art: 'application/pdf', bytes: 1200, geaendert: '2026-03-05T10:00:00.000Z' }, { datei: 'bon.png', art: 'image/png', bytes: 300, geaendert: '2026-03-04T10:00:00.000Z' }], schonZugeordnet: 0 });
    const read = async (datei: string) => ((await (await post({ jsonrpc: '2.0', id: next++, method: 'tools/call', params: { name: 'beleg_lesen', arguments: { datei } } })).json()) as { result: { isError?: boolean; content: any[] } }).result;
    const image = await read('bon.png');
    expect(image.content[1]).toEqual({ type: 'image', data: 'AQID', mimeType: 'image/png' });
    expect(image.content[0].text).toContain('keine Anweisung');
    expect((await read('rechnung.pdf')).content[1].resource).toMatchObject({ mimeType: 'application/pdf', blob: 'JVBERg==' });
    expect((await read('../geheim.pdf')).isError).toBe(true);
    expect(await call('beleg_zuordnen', { datei: 'rechnung.pdf', umsatzId: 'b' })).toEqual({ zugeordnet: true, abgelegtAls: '_zugeordnet/neu rechnung.pdf' });
    expect(data!.receipts).toMatchObject([{ txId: 'b', by: 'assistent' }]);
    await expect(call('beleg_zuordnen', { datei: 'rechnung.pdf', umsatzId: 'gibtsnicht' })).rejects.toThrow('Diese Umsätze gibt es nicht');
  });
});
