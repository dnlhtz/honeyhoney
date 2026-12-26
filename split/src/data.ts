import { createClient, type RealtimeChannel } from '@supabase/supabase-js';
import { useSyncExternalStore } from 'react';
import { overlay, type Entry, type Group, type Member } from './core.ts';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_KEY as string | undefined;
export const configured = !!url && !!key;

const AUTH_KEY = 'honeysplit:auth';
const USER_KEY = 'honeysplit:user';
export const db = createClient(url || 'http://localhost', key || 'fehlt', { auth: { storageKey: AUTH_KEY, detectSessionInUrl: false } });

/** Was dieses Gerät weiß. Liegt je Konto im Browser, damit die App ohne Netz öffnet. */
interface Cache {
  groups: Group[];
  members: Member[];
  invites: Record<string, string>;
  entries: Entry[];
  /** Eigene Einträge, die der Server noch nicht hat. Neuere Fassungen ersetzen ältere. */
  pending: Entry[];
}

export interface State extends Cache {
  user?: string;
  /** Erster Abruf ist durch, oder es liegt schon etwas auf dem Gerät. */
  ready: boolean;
  offline: boolean;
  problem?: string;
}

const EMPTY: Cache = { groups: [], members: [], invites: {}, entries: [], pending: [] };
const cacheKey = (user: string) => `honeysplit:daten:${user}`;

function load(user: string): Partial<State> {
  try {
    const text = localStorage.getItem(cacheKey(user));
    if (text) return { ...EMPTY, ...(JSON.parse(text) as Cache), ready: true };
  } catch {
    // Unlesbarer Zwischenspeicher: neu vom Server holen.
  }
  return { ...EMPTY, ready: false };
}

const known = localStorage.getItem(USER_KEY) ?? undefined;
let state: State = { ...EMPTY, ready: false, offline: !navigator.onLine, user: known, ...(known ? load(known) : {}) };
const listeners = new Set<() => void>();

function set(change: Partial<State>): void {
  state = { ...state, ...change };
  if (state.user && state.ready) {
    const { groups, members, invites, entries, pending } = state;
    try {
      localStorage.setItem(cacheKey(state.user), JSON.stringify({ groups, members, invites, entries, pending }));
    } catch {
      state = { ...state, problem: 'Der Speicher dieses Browsers ist voll. Ohne Netz fehlen neue Einträge.' };
    }
  }
  for (const l of listeners) l();
}

export const useApp = (): State => useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => state);
export const entriesOf = (s: State, group: string): Entry[] => overlay(s.entries, s.pending).filter((e) => e.group_id === group);
export const dismissProblem = (): void => set({ problem: undefined });

const MESSAGES: [RegExp, string][] = [
  [/invalid login credentials/i, 'E-Mail oder Passwort stimmt nicht.'],
  [/already registered/i, 'Diese E-Mail hat schon ein Konto. Melde dich an.'],
  [/failed to fetch|networkerror|load failed/i, 'Keine Verbindung. Das geht nur mit Netz.'],
  [/password should|weak/i, 'Dieses Passwort ist zu schwach.'],
  [/rate limit/i, 'Zu viele Versuche. Warte ein paar Minuten.'],
  [/validate email|invalid.*email/i, 'Diese E-Mail-Adresse ist ungültig.'],
  [/row-level security/i, 'Dafür fehlt dir der Zugriff.'],
  [/check constraint/i, 'Eine Eingabe ist leer oder zu lang.'],
];
export const explain = (e: unknown): string => {
  const text = e && typeof e === 'object' && 'message' in e ? String(e.message) : String(e);
  return MESSAGES.find(([r]) => r.test(text))?.[1] ?? text;
};

function ok<T>(result: { data: T; error: { message: string } | null }): T {
  if (result.error) throw new Error(result.error.message);
  return result.data;
}

/** Diese Antworten ändern sich durch Warten nicht. Bei allen anderen bleibt der Eintrag liegen. */
const FINAL = new Set([400, 403, 404, 409, 422]);

async function push(user: string): Promise<void> {
  while (state.pending[0] && state.user === user) {
    const entry = state.pending[0];
    const { updated_at: _, ...row } = entry;
    const { data, error, status } = await db.from('entries').upsert(row).select().single();
    if (state.user !== user) return;
    if (error && !FINAL.has(status)) throw new Error(error.message);
    // Während des Sendens kann schon eine neuere Fassung dazugekommen sein.
    const pending = state.pending.filter((e) => e !== entry);
    if (error) set({ pending, problem: `„${entry.title}“ wurde nicht gespeichert: ${explain(error)}` });
    else set({ pending, entries: overlay(state.entries, [data as Entry]) });
  }
}

const PAGE = 1000;

async function pull(user: string): Promise<void> {
  const [groups, members, invites] = await Promise.all([
    db.from('groups').select('id, name, created_by').order('created_at').then(ok),
    db.from('members').select('id, group_id, name, user_id, weight').order('created_at').order('name').then(ok),
    db.from('invites').select('group_id, token').then(ok),
  ]);
  const ids = new Set(groups!.map((g) => g.id as string));
  // Nur Neues holen, außer bei einer Gruppe, die dieses Gerät noch nicht kennt: Dort sind auch alte Einträge neu.
  const complete = state.ready && [...ids].every((id) => state.groups.some((g) => g.id === id));
  const newest = complete ? state.entries.reduce((a, e) => (e.updated_at && e.updated_at > a ? e.updated_at : a), '') : '';
  const since = newest && new Date(Date.parse(newest) - 5 * 60_000).toISOString();
  const fresh: Entry[] = [];
  for (let from = 0; ; from += PAGE) {
    let query = db.from('entries').select('id, group_id, kind, title, amount, date, payer_id, mode, shares, category, note, deleted_at, updated_at');
    if (since) query = query.gte('updated_at', since);
    const page = ok(await query.order('updated_at').order('id').range(from, from + PAGE - 1)) as Entry[];
    fresh.push(...page);
    if (page.length < PAGE) break;
  }
  if (state.user !== user) return;
  set({
    groups: groups as Group[], members: members as Member[],
    invites: Object.fromEntries(invites!.map((i) => [i.group_id, i.token])),
    entries: overlay(since ? state.entries : [], fresh).filter((e) => ids.has(e.group_id)),
    pending: state.pending.filter((e) => ids.has(e.group_id)),
    ready: true, offline: false,
  });
}

let running: Promise<void> | undefined;
let again = false;

/** Sendet Eigenes und holt Neues. Läuft nie doppelt; ein Aufruf währenddessen hängt einen weiteren Durchgang an. */
export function sync(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      const { user } = state;
      if (!user) return;
      try {
        await push(user);
        await pull(user);
      } catch (e) {
        if (state.user !== user) return;
        const lost = !navigator.onLine || /fetch|network|load failed/i.test(String(e));
        set(lost ? { offline: true } : { problem: explain(e) });
      }
    } while (again);
  })().finally(() => { running = undefined; });
  return running;
}

export function saveEntry(entry: Entry): void {
  set({ pending: [...state.pending.filter((e) => e.id !== entry.id), entry] });
  void sync();
}

export const deleteEntry = (entry: Entry): void => saveEntry({ ...entry, deleted_at: new Date().toISOString() });

export async function createGroup(name: string, me: string, others: string[]): Promise<string> {
  const id = ok(await db.rpc('create_group', { group_name: name, my_name: me, others })) as string;
  await sync();
  return id;
}

export interface Invite { group_id: string; name: string; joined: boolean; free: { id: string; name: string }[] }
export const peekInvite = async (token: string): Promise<Invite | null> => ok(await db.rpc('peek_invite', { invite: token })) as Invite | null;

export async function joinGroup(token: string, who: { member?: string; name?: string }): Promise<string> {
  const id = ok(await db.rpc('join_group', { invite: token, as_member: who.member ?? null, my_name: who.name ?? null })) as string;
  await sync();
  return id;
}

export const renameGroup = async (id: string, name: string): Promise<void> => { ok(await db.from('groups').update({ name: name.trim() }).eq('id', id)); await sync(); };
export const deleteGroup = async (id: string): Promise<void> => { ok(await db.from('groups').delete().eq('id', id)); await sync(); };
export const addMember = async (group_id: string, name: string): Promise<void> => { ok(await db.from('members').insert({ group_id, name: name.trim() })); await sync(); };
export const editMember = async (id: string, change: { name?: string; weight?: number }): Promise<void> => { ok(await db.from('members').update(change).eq('id', id)); await sync(); };
export const removeMember = async (id: string): Promise<void> => { ok(await db.from('members').delete().eq('id', id)); await sync(); };
export const unlinkMember = async (id: string): Promise<void> => { ok(await db.rpc('unlink_member', { member: id })); await sync(); };

export async function signIn(email: string, password: string, fresh: boolean): Promise<void> {
  const { data, error } = await (fresh ? db.auth.signUp({ email, password }) : db.auth.signInWithPassword({ email, password }));
  if (error) throw new Error(error.message);
  if (!data.session) throw new Error('Das Konto wartet auf eine Bestätigung per E-Mail. In Supabase muss „Confirm email“ ausgeschaltet sein.');
}

let leaving = false;

/** Entfernt auch die Daten von diesem Gerät. Läuft dagegen nur die Sitzung ab, bleiben sie bis zur nächsten Anmeldung liegen. */
export async function signOut(): Promise<void> {
  leaving = true;
  await db.auth.signOut({ scope: 'local' }).finally(() => { leaving = false; });
}

let channel: RealtimeChannel | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

function listen(): void {
  if (channel) return;
  const changed = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void sync(), 200);
  };
  channel = db.channel('aenderungen');
  for (const table of ['groups', 'members', 'entries']) channel.on('postgres_changes', { event: '*', schema: 'public', table }, changed);
  // Nach jeder neuen Verbindung nachholen, was dazwischen passiert ist.
  channel.subscribe((status) => { if (status === 'SUBSCRIBED') changed(); });
}

export function start(): void {
  if (!configured) return;
  db.auth.onAuthStateChange((event, session) => {
    // Ohne Netz lässt sich eine abgelaufene Sitzung nicht erneuern. Das ist keine Abmeldung.
    if (!session && (event === 'SIGNED_OUT' || !localStorage.getItem(AUTH_KEY))) {
      if (leaving && state.user) localStorage.removeItem(cacheKey(state.user));
      localStorage.removeItem(USER_KEY);
      if (channel) void db.removeChannel(channel);
      channel = undefined;
      set({ ...EMPTY, user: undefined, ready: false });
    } else if (session) {
      const user = session.user.id;
      if (user !== state.user) {
        localStorage.setItem(USER_KEY, user);
        set({ user, ...load(user) });
      }
      // Supabase hält hier eine Sperre, Abrufe erst danach.
      setTimeout(() => { listen(); void sync(); }, 0);
    }
  });
  addEventListener('online', () => void sync());
  addEventListener('offline', () => set({ offline: true }));
  // Die Sofortmeldungen kommen nicht garantiert an, etwa während Supabase die Leitung erst aufbaut.
  setInterval(() => { if (!document.hidden && state.user) void sync(); }, 30_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void sync(); });
}
