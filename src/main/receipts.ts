import { copyFile, mkdir, readdir, readFile, rename, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';

/** Hierhin wandern Belege, sobald sie an einem Umsatz hängen. */
export const DONE = '_zugeordnet';
export const MAX_READ = 15_000_000;

const TYPES: Record<string, string> = {
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.heic': 'image/heic', '.tif': 'image/tiff', '.tiff': 'image/tiff', '.txt': 'text/plain', '.eml': 'message/rfc822', '.xml': 'application/xml',
};

export interface InboxFile {
  name: string;
  size: number;
  /** Zeitpunkt der letzten Änderung. */
  modified: string;
  type: string;
}

export class ReceiptError extends Error {}

export const typeOf = (name: string): string | undefined => TYPES[extname(name).toLowerCase()];

/** Ein Dateiname ohne Pfad. Alles andere könnte aus dem Ordner herausführen. */
function plain(name: string): string {
  if (!name || name !== basename(name) || name.startsWith('.') || name.includes('\\') || name.includes('\0')) throw new ReceiptError(`„${name}“ ist kein Dateiname aus dem Belegordner.`);
  return name;
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false);
}

/** Ein freier Name im Ordner: bei Bedarf mit „(2)“, „(3)“ und so weiter. */
async function free(folder: string, name: string): Promise<string> {
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 1; i < 1000; i++) {
    const candidate = i === 1 ? name : `${stem} (${i})${ext}`;
    if (!(await exists(join(folder, candidate)))) return candidate;
  }
  throw new ReceiptError('Im Belegordner liegen zu viele Dateien mit diesem Namen.');
}

/** Neue Belege: Dateien direkt im Ordner, ohne versteckte und ohne unbekannte Arten. Neueste zuerst. */
export async function inbox(folder: string): Promise<InboxFile[]> {
  let entries;
  try {
    entries = await readdir(folder, { withFileTypes: true });
  } catch {
    throw new ReceiptError('Der Belegordner ist nicht erreichbar. Wähle ihn unter „Belege“ neu.');
  }
  const out: InboxFile[] = [];
  for (const e of entries) {
    const type = typeOf(e.name);
    if (!e.isFile() || e.name.startsWith('.') || !type) continue;
    const s = await stat(join(folder, e.name));
    out.push({ name: e.name, size: s.size, modified: s.mtime.toISOString(), type });
  }
  return out.sort((a, b) => b.modified.localeCompare(a.modified));
}

const clean = (text: string): string => text.replace(/[\\/:*?"<>|\0-\x1f]/g, ' ').replace(/\s+/g, ' ').trim();

/** Der Name eines zugeordneten Belegs: Tag und Gegenseite des Umsatzes, dann der bisherige Name. */
export function receiptName(original: string, tx: { date: string; name: string }): string {
  const ext = extname(original);
  const stem = clean(original.slice(0, original.length - ext.length)).slice(0, 80) || 'Beleg';
  const who = clean(tx.name).slice(0, 40);
  const prefix = `${tx.date}${who ? ` ${who}` : ''}`;
  return stem.startsWith(prefix) ? `${stem}${ext.toLowerCase()}` : `${prefix} ${stem}${ext.toLowerCase()}`;
}

async function target(folder: string, original: string, tx: { date: string; name: string }): Promise<{ dir: string; name: string }> {
  if (!typeOf(original)) throw new ReceiptError('Als Beleg gehen PDF, Bilder, Textdateien und E-Mails.');
  const dir = join(folder, DONE);
  await mkdir(dir, { recursive: true });
  return { dir, name: await free(dir, receiptName(original, tx)) };
}

/** Hängt eine Datei aus dem Belegordner an einen Umsatz: Sie wandert nach „_zugeordnet“. Liefert den neuen Namen. */
export async function moveFromInbox(folder: string, name: string, tx: { date: string; name: string }): Promise<string> {
  const from = join(folder, plain(name));
  if (!(await stat(from).then((s) => s.isFile(), () => false))) throw new ReceiptError(`Im Belegordner liegt keine Datei „${name}“.`);
  const to = await target(folder, name, tx);
  await rename(from, join(to.dir, to.name));
  return to.name;
}

/** Übernimmt eine Datei von irgendwo auf dem Rechner. Liegt sie schon im Belegordner, wird sie verschoben, sonst kopiert. */
export async function addFromPath(folder: string, path: string, tx: { date: string; name: string }): Promise<string> {
  if (!(await stat(path).then((s) => s.isFile(), () => false))) throw new ReceiptError('Das ist keine Datei.');
  const inside = (await realpath(dirname(path))) === (await realpath(folder));
  if (inside) return moveFromInbox(folder, basename(path), tx);
  const to = await target(folder, basename(path), tx);
  await copyFile(path, join(to.dir, to.name));
  return to.name;
}

export async function addBytes(folder: string, original: string, bytes: Uint8Array, tx: { date: string; name: string }): Promise<string> {
  const to = await target(folder, plain(basename(original)), tx);
  await writeFile(join(to.dir, to.name), bytes, { flag: 'wx' });
  return to.name;
}

/** Löst die Zuordnung: Die Datei kommt zurück zu den neuen Belegen. Fehlt sie schon, ist das kein Fehler. */
export async function release(folder: string, file: string): Promise<void> {
  const from = join(folder, DONE, plain(file));
  if (!(await exists(from))) return;
  await rename(from, join(folder, await free(folder, file)));
}

export const assignedPath = (folder: string, file: string): string => join(folder, DONE, plain(file));

export async function readInbox(folder: string, name: string): Promise<{ type: string; bytes: Buffer }> {
  const path = join(folder, plain(name));
  const s = await stat(path).catch(() => undefined);
  const type = typeOf(name);
  if (!s?.isFile() || !type) throw new ReceiptError(`Im Belegordner liegt keine Datei „${name}“.`);
  if (s.size > MAX_READ) throw new ReceiptError(`„${name}“ ist mit ${Math.round(s.size / 1_000_000)} MB zu groß zum Lesen.`);
  return { type, bytes: await readFile(path) };
}
