import { createCipheriv, createDecipheriv, randomBytes, scrypt as scryptCallback, type ScryptOptions } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { unzipSync, zipSync } from 'fflate';
import type { Data } from '../core/types.ts';
import type { EnableBankingConfig } from '../bank/enablebanking.ts';
import type { FintsConfig } from '../bank/fints.ts';

export interface Contents {
  data: Data;
  secrets: { enableBanking?: EnableBankingConfig; fints?: FintsConfig; mcpToken?: string; aiKey?: string };
}

interface Header {
  format: 'honeyhoney-1';
  salt: string;
  /** Der zufällige Datenschlüssel, verschlossen mit dem Passwort. */
  key: string;
}

const SCRYPT: ScryptOptions = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };

const derive = (password: string, salt: Buffer): Promise<Buffer> =>
  new Promise((resolve, reject) => scryptCallback(password.normalize('NFC'), salt, 32, SCRYPT, (e, key) => (e ? reject(e) : resolve(key))));

function seal(key: Buffer, plain: Uint8Array, context: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

function unseal(key: Buffer, sealed: Uint8Array, context: string): Buffer {
  const buf = Buffer.from(sealed);
  const decipher = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12)).setAAD(Buffer.from(context));
  decipher.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]);
}

/** Schreibt erst daneben und tauscht dann: Ein Absturz lässt immer eine vollständige Datei zurück. */
async function writeSafely(path: string, bytes: Uint8Array): Promise<void> {
  const tmp = `${path}.${randomBytes(4).toString('hex')}.tmp`;
  const file = await open(tmp, 'w', 0o600);
  try {
    await file.writeFile(bytes);
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(tmp, path);
}

export class WrongPassword extends Error {
  constructor() {
    super('Das Passwort stimmt nicht.');
  }
}

/** Aufbau der Datei: eine Kopfzeile als JSON, dann der verschlüsselte Inhalt. */
function parse(bytes: Buffer): { header: Header; body: Buffer } {
  const end = bytes.indexOf(10);
  const header = end > 0 ? (JSON.parse(bytes.subarray(0, end).toString()) as Header) : undefined;
  if (header?.format !== 'honeyhoney-1') throw new Error('Diese Datei ist kein HoneyHoney-Tresor.');
  return { header, body: bytes.subarray(end + 1) };
}

export class Vault {
  private queue: Promise<void> = Promise.resolve();
  private closed = false;

  private constructor(private path: string, private key: Buffer, private header: Header, public contents: Contents) {}

  static exists = (path: string): boolean => existsSync(path);

  static async create(path: string, password: string, contents: Contents): Promise<Vault> {
    if (existsSync(path)) throw new Error('Es gibt schon einen Tresor.');
    await mkdir(dirname(path), { recursive: true });
    const key = randomBytes(32);
    const vault = new Vault(path, key, await lockKey(key, password), contents);
    await vault.save();
    return vault;
  }

  static async open(path: string, password: string): Promise<Vault> {
    const { header, body } = parse(await readFile(path));
    const outer = await derive(password, Buffer.from(header.salt, 'base64'));
    let key: Buffer;
    try {
      key = unseal(outer, Buffer.from(header.key, 'base64'), 'key');
    } catch {
      throw new WrongPassword();
    }
    try {
      return new Vault(path, key, header, JSON.parse(unseal(key, body, 'data').toString()) as Contents);
    } catch (e) {
      throw new Error('Die Tresordatei ist beschädigt. Stelle eine Sicherung wieder her.', { cause: e });
    }
  }

  /** Speichert den aktuellen Stand; gleichzeitige Aufrufe laufen nacheinander. */
  save(): Promise<void> {
    // Nach dem Sperren ist der Schlüssel gelöscht. Ein später Vorgang darf damit nichts mehr schreiben.
    if (this.closed) return Promise.reject(new Error('Der Tresor ist gesperrt.'));
    const run = this.queue.then(() => {
      const body = seal(this.key, Buffer.from(JSON.stringify(this.contents)), 'data');
      return writeSafely(this.path, Buffer.concat([Buffer.from(`${JSON.stringify(this.header)}\n`), body]));
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async changePassword(current: string, next: string): Promise<void> {
    const outer = await derive(current, Buffer.from(this.header.salt, 'base64'));
    try {
      unseal(outer, Buffer.from(this.header.key, 'base64'), 'key');
    } catch {
      throw new WrongPassword();
    }
    this.header = await lockKey(this.key, next);
    await this.save();
  }

  private get files(): string {
    return join(dirname(this.path), 'dokumente');
  }

  private file(id: string): string {
    if (!/^[\w-]+$/.test(id)) throw new Error('Ungültige Kennung.');
    return join(this.files, id);
  }

  async writeFile(id: string, bytes: Uint8Array): Promise<void> {
    await mkdir(this.files, { recursive: true });
    await writeSafely(this.file(id), seal(this.key, bytes, `file:${id}`));
  }

  async readFile(id: string): Promise<Uint8Array> {
    return unseal(this.key, await readFile(this.file(id)), `file:${id}`);
  }

  async deleteFile(id: string): Promise<void> {
    await rm(this.file(id), { force: true });
  }

  /** Eine Sicherung enthält nur bereits verschlüsselte Dateien und braucht dasselbe Passwort. */
  async backup(target: string): Promise<void> {
    await this.save();
    const entries: Record<string, Uint8Array> = { 'tresor.honey': await readFile(this.path) };
    for (const { id } of this.contents.data.statements) entries[`dokumente/${id}`] = await readFile(this.file(id));
    await writeSafely(target, zipSync(entries, { level: 0 }));
  }

  /** Öffnet die Sicherung probeweise und ersetzt den Tresor erst danach. Der alte bleibt daneben liegen. */
  static async restore(source: string, path: string, password: string): Promise<Vault> {
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(await readFile(source));
    } catch {
      throw new Error('Diese Datei ist keine HoneyHoney-Sicherung.');
    }
    const main = entries['tresor.honey'];
    if (!main) throw new Error('Diese Datei ist keine HoneyHoney-Sicherung.');
    const staging = `${dirname(path)}.neu-${randomBytes(4).toString('hex')}`;
    try {
      await mkdir(join(staging, 'dokumente'), { recursive: true });
      await writeSafely(join(staging, 'tresor.honey'), main);
      for (const [name, bytes] of Object.entries(entries)) {
        const id = /^dokumente\/([\w-]+)$/.exec(name)?.[1];
        if (id) await writeSafely(join(staging, 'dokumente', id), bytes);
      }
      await Vault.open(join(staging, 'tresor.honey'), password);
      if (existsSync(dirname(path))) await rename(dirname(path), `${dirname(path)}.alt-${new Date().toISOString().replace(/[:.]/g, '-')}`);
      await rename(staging, dirname(path));
    } catch (e) {
      await rm(staging, { recursive: true, force: true });
      throw e;
    }
    return Vault.open(path, password);
  }

  /** Entfernt Dokumente, die in den Daten nicht mehr vorkommen. */
  async sweep(): Promise<void> {
    const known = new Set(this.contents.data.statements.map((s) => s.id));
    for (const name of await readdir(this.files).catch(() => [])) if (!known.has(name)) await rm(join(this.files, name), { force: true });
  }

  close(): Promise<void> {
    this.closed = true;
    return this.queue.then(() => { this.key.fill(0); });
  }
}

async function lockKey(key: Buffer, password: string): Promise<Header> {
  const salt = randomBytes(16);
  return { format: 'honeyhoney-1', salt: salt.toString('base64'), key: seal(await derive(password, salt), key, 'key').toString('base64') };
}
