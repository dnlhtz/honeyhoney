/** Prüft Zugriffsregeln und Eingangsprüfungen gegen ein lokales Supabase (`npx supabase start` im Ordner split). */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, expect, test } from 'vitest';

const url = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
const key = process.env.SUPABASE_KEY ?? 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH';
const client = () => createClient(url, key, { auth: { persistSession: false } });

async function person(name: string): Promise<SupabaseClient> {
  const c = client();
  const { error } = await c.auth.signUp({ email: `${name}-${crypto.randomUUID()}@example.com`, password: 'ein langes Passwort' });
  if (error) throw error;
  return c;
}

let anna: SupabaseClient;
let ben: SupabaseClient;
let eve: SupabaseClient;
let group: string;
let token: string;
let ids: Record<string, string>;
const entry = (change: object = {}) => ({
  id: crypto.randomUUID(), group_id: group, kind: 'ausgabe', title: 'Einkauf', amount: 1001, date: '2026-12-26', payer_id: ids.Anna, mode: 'anteile',
  shares: [{ member: ids.Anna, amount: 501, weight: 1 }, { member: ids.Ben, amount: 500, weight: 1 }], ...change,
});

beforeAll(async () => {
  [anna, ben, eve] = await Promise.all(['anna', 'ben', 'eve'].map(person)) as [SupabaseClient, SupabaseClient, SupabaseClient];
  const made = await anna.rpc('create_group', { group_name: 'Haushalt', my_name: 'Anna', others: ['Ben', 'Cem', ' '] });
  expect(made.error).toBeNull();
  group = made.data;
  token = (await anna.from('invites').select('token').single()).data!.token;
  ids = Object.fromEntries((await anna.from('members').select('id, name')).data!.map((m) => [m.name, m.id]));
  expect(Object.keys(ids).sort()).toEqual(['Anna', 'Ben', 'Cem']);
});

test('Fremde sehen und ändern nichts, auch nicht mit der Kennung der Gruppe', async () => {
  const mine = entry();
  expect((await anna.from('entries').insert(mine)).error).toBeNull();
  for (const c of [eve, client()]) {
    for (const table of ['groups', 'members', 'invites', 'entries']) expect((await c.from(table).select()).data ?? []).toEqual([]);
    expect((await c.from('entries').insert(entry())).error).not.toBeNull();
    expect((await c.from('entries').upsert({ ...mine, title: 'Fremd' })).error).not.toBeNull();
    expect((await c.from('members').insert({ group_id: group, name: 'Eve' })).error).not.toBeNull();
    await c.from('entries').update({ title: 'Fremd' }).eq('id', mine.id);
    await c.from('groups').update({ name: 'Fremd' }).eq('id', group);
    await c.from('groups').delete().eq('id', group);
    expect((await c.rpc('unlink_member', { member: ids.Anna })).error).not.toBeNull();
    expect((await c.rpc('join_group', { invite: 'falsch', my_name: 'Eve' })).error).not.toBeNull();
    expect((await c.rpc('peek_invite', { invite: 'falsch' })).data).toBeNull();
  }
  expect((await client().rpc('peek_invite', { invite: token })).error).not.toBeNull();
  expect((await client().rpc('create_group', { group_name: 'x', my_name: 'y' })).error).not.toBeNull();
  expect((await anna.from('groups').select('name').single()).data).toEqual({ name: 'Haushalt' });
  expect((await anna.from('entries').select('title').eq('id', mine.id).single()).data).toEqual({ title: 'Einkauf' });
});

test('Mit Einladung beitreten: jede Person nur einmal, danach ist alles sichtbar', async () => {
  expect((await ben.rpc('peek_invite', { invite: token })).data).toMatchObject({ name: 'Haushalt', joined: false, free: [{ name: 'Ben' }, { name: 'Cem' }] });
  expect((await ben.rpc('join_group', { invite: token, as_member: ids.Anna })).error?.message).toContain('schon vergeben');
  expect((await ben.rpc('join_group', { invite: token, as_member: ids.Ben })).data).toBe(group);
  expect((await ben.rpc('join_group', { invite: token, my_name: 'Nochmal' })).data).toBe(group);
  expect((await ben.from('members').select('id')).data).toHaveLength(3);
  expect((await ben.from('entries').insert(entry({ payer_id: ids.Ben }))).error).toBeNull();
  // Niemand kann ein Konto umhängen oder eine fremde Person übernehmen.
  const user = (await ben.auth.getUser()).data.user!.id;
  expect((await ben.from('members').update({ user_id: user }).eq('id', ids.Cem!)).error).not.toBeNull();
  // Nur wer die Gruppe angelegt hat, löscht sie oder trennt andere.
  await ben.from('groups').delete().eq('id', group);
  expect((await ben.from('groups').select('id')).data).toHaveLength(1);
  expect((await ben.rpc('unlink_member', { member: ids.Anna })).error).not.toBeNull();
});

test('Unstimmige Einträge kommen nicht in die Datenbank', async () => {
  const other = (await eve.rpc('create_group', { group_name: 'Eve', my_name: 'Eve' })).data as string;
  const eveId = (await eve.from('members').select('id').eq('group_id', other).single()).data!.id;
  const bad: [object, string][] = [
    [{ amount: 1000 }, 'nicht den Betrag'], [{ amount: 0 }, ''], [{ amount: -5 }, ''], [{ shares: [] }, 'fehlt'], [{ shares: {} }, 'fehlt'],
    [{ shares: [{ member: eveId, amount: 1001 }] }, 'ungültig'], [{ payer_id: eveId }, 'gehört nicht'],
    [{ shares: [{ member: ids.Anna, amount: 1002 }, { member: ids.Ben, amount: -1 }] }, 'ungültig'],
    [{ shares: [{ member: ids.Anna, amount: 501 }, { member: ids.Anna, amount: 500 }] }, 'doppelt'],
    [{ kind: 'ausgleich' }, 'genau eine andere'], [{ kind: 'ausgleich', shares: [{ member: ids.Anna, amount: 1001 }] }, 'genau eine andere'],
    [{ kind: 'geschenk' }, ''], [{ title: ' ' }, ''],
  ];
  for (const [change, text] of bad) {
    const { error } = await anna.from('entries').insert(entry(change));
    expect(error, JSON.stringify(change)).not.toBeNull();
    expect(error!.message).toContain(text);
  }
  const good = entry();
  await anna.from('entries').insert(good);
  expect((await anna.from('entries').upsert({ ...good, group_id: other })).error).not.toBeNull();
});

test('Zweimal senden legt nichts doppelt an, der Urheber bleibt', async () => {
  const e = entry({ title: 'Doppelt' });
  await anna.from('entries').upsert(e);
  await ben.from('entries').upsert({ ...e, title: 'Doppelt geändert', created_by: (await ben.auth.getUser()).data.user!.id });
  const { data } = await anna.from('entries').select('title, created_by').eq('id', e.id);
  expect(data).toEqual([{ title: 'Doppelt geändert', created_by: (await anna.auth.getUser()).data.user!.id }]);
});

test('Personen entfernen: nur ohne Einträge und ohne Konto', async () => {
  expect((await anna.from('members').insert({ group_id: group, name: 'Dora' })).error).toBeNull();
  const dora = (await anna.from('members').select('id').eq('name', 'Dora').single()).data!.id;
  const e = entry({ payer_id: dora });
  expect((await anna.from('entries').insert(e)).error).toBeNull();
  expect((await anna.from('members').delete().eq('id', dora)).error?.message).toContain('kommt in Einträgen vor');
  await anna.from('entries').update({ deleted_at: new Date().toISOString() }).eq('id', e.id);
  expect((await anna.from('members').delete().eq('id', dora)).error).toBeNull();
  await anna.from('members').delete().eq('id', ids.Ben!);
  expect((await anna.from('members').select('id').eq('id', ids.Ben!)).data).toHaveLength(1);
});

test('Trennen nimmt den Zugang und entwertet den alten Link, Löschen räumt alles ab', async () => {
  expect((await anna.rpc('unlink_member', { member: ids.Ben })).error).toBeNull();
  expect((await ben.from('entries').select('id').eq('group_id', group)).data).toEqual([]);
  expect((await ben.rpc('join_group', { invite: token, as_member: ids.Ben })).error).not.toBeNull();
  expect((await anna.from('groups').delete().eq('id', group)).error).toBeNull();
  for (const table of ['groups', 'members', 'invites', 'entries']) expect((await anna.from(table).select()).data).toEqual([]);
});
