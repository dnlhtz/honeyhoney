import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { emptyData, reduce } from '../src/core/store.ts';
import { Vault } from '../src/main/vault.ts';

const PASSWORD = 'ein langes Passwort';
const contents = () => ({ data: emptyData(), secrets: { enableBanking: { applicationId: 'id', privateKey: 'sehr-geheim', redirectUrl: 'https://localhost/', links: [] } } });
const place = async () => join(await mkdtemp(join(tmpdir(), 'honey-')), 'tresor', 'tresor.honey');

describe('Tresor', () => {
  it('speichert verschlüsselt und öffnet nur mit dem richtigen Passwort', async () => {
    const path = await place();
    await Vault.create(path, PASSWORD, contents());
    expect((await readFile(path)).includes('sehr-geheim')).toBe(false);
    expect((await Vault.open(path, PASSWORD)).contents.secrets.enableBanking?.privateKey).toBe('sehr-geheim');
    await expect(Vault.open(path, 'falsches Passwort')).rejects.toThrow('Das Passwort stimmt nicht.');
    await expect(Vault.create(path, PASSWORD, contents())).rejects.toThrow('Es gibt schon einen Tresor.');
  });

  it('bemerkt veränderte Dateien', async () => {
    const path = await place();
    await Vault.create(path, PASSWORD, contents());
    const bytes = await readFile(path);
    bytes[bytes.length - 1]! ^= 1;
    await writeFile(path, bytes);
    await expect(Vault.open(path, PASSWORD)).rejects.toThrow(/beschädigt/);
  });

  it('ändert das Passwort und lässt Dokumente lesbar', async () => {
    const path = await place();
    const v = await Vault.create(path, PASSWORD, contents());
    await v.writeFile('doc-1', Buffer.from('%PDF-inhalt'));
    await expect(v.changePassword('falsch', 'neues Passwort 1')).rejects.toThrow('Das Passwort stimmt nicht.');
    await v.changePassword(PASSWORD, 'neues Passwort 1');
    await expect(Vault.open(path, PASSWORD)).rejects.toThrow();
    const again = await Vault.open(path, 'neues Passwort 1');
    expect(Buffer.from(await again.readFile('doc-1')).toString()).toBe('%PDF-inhalt');
    await expect(again.readFile('../tresor.honey')).rejects.toThrow('Ungültige Kennung.');
  });

  it('schreibt nach dem Sperren nichts mehr', async () => {
    const path = await place();
    const v = await Vault.create(path, PASSWORD, contents());
    const pending = v.save();
    await v.close();
    await pending;
    await expect(v.save()).rejects.toThrow('Der Tresor ist gesperrt.');
    await Vault.open(path, PASSWORD);
  });

  it('sichert und stellt wieder her, ohne bei falschem Passwort etwas anzufassen', async () => {
    const path = await place();
    const v = await Vault.create(path, PASSWORD, contents());
    v.contents.data = reduce(v.contents.data, { type: 'statement/add', statement: { id: 'doc-1', accountId: 'a', name: 'Auszug', date: '2026-01-01', size: 3 } });
    await v.writeFile('doc-1', Buffer.from('abc'));
    const backup = join(path, '..', '..', 'x.honeybackup');
    await v.backup(backup);
    const other = await place();
    await Vault.create(other, 'anderes Passwort', contents());
    await expect(Vault.restore(backup, other, 'anderes Passwort')).rejects.toThrow('Das Passwort stimmt nicht.');
    await Vault.open(other, 'anderes Passwort');
    const restored = await Vault.restore(backup, other, PASSWORD);
    expect(Buffer.from(await restored.readFile('doc-1')).toString()).toBe('abc');
    expect((await readdir(join(other, '..', '..'))).filter((n) => n.includes('.alt-'))).toHaveLength(1);
  });
}, 60_000);
