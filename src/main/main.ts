import { app, BrowserWindow, dialog, ipcMain, Menu, powerMonitor, session as electronSession, shell } from 'electron';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Data, Payment } from '../core/types.ts';
import { emptyData, reduce, type Action } from '../core/store.ts';
import { paymentProblems } from '../core/payments.ts';
import { FinApi, type FinApiConfig } from '../bank/finapi.ts';
import { BankError, type BankSession, type FormOutcome } from '../bank/provider.ts';
import { Vault } from './vault.ts';
import { CALLS, type Api, type BankState } from './api.ts';

// Tests bekommen ein eigenes Verzeichnis und einen Ersatzserver. In der fertigen App ist beides abgeschaltet.
const testDir = app.isPackaged ? undefined : process.env.HONEY_DIR;
const testServer = app.isPackaged ? undefined : process.env.HONEY_FINAPI;
// Die Oberfläche ist deutsch, also auch Datumsfelder und PDF-Ansicht.
app.commandLine.appendSwitch('lang', 'de');
if (testDir) app.setPath('userData', testDir);
const vaultPath = (): string => join(app.getPath('userData'), 'tresor', 'tresor.honey');

let window: BrowserWindow | undefined;
let vault: Vault | undefined;
let provider: FinApi | undefined;
let bank: BankState = { waiting: false, problems: [] };
let running: AbortController | undefined;
let bankPage: string | undefined;

const send = (channel: string, value?: unknown): void => {
  if (window && !window.isDestroyed()) window.webContents.send(channel, value);
};

function opened(): Vault {
  if (!vault) throw new Error('Der Tresor ist gesperrt.');
  return vault;
}

const getData = (): Data => opened().contents.data;

async function apply(action: Action, notify = true): Promise<void> {
  const v = opened();
  v.contents.data = reduce(v.contents.data, action);
  await v.save();
  if (notify) send('data', v.contents.data);
}

function setBank(next: Partial<BankState>): void {
  bank = { ...bank, ...next };
  send('bank', bank);
}

function finapi(): FinApi {
  const v = opened();
  const config = v.contents.secrets.finapi;
  if (!config) throw new Error('Hinterlege zuerst deinen finAPI-Zugang in den Einstellungen.');
  provider ??= makeProvider(config, async (user) => {
    v.contents.secrets.finapi = { ...config, user };
    await v.save();
  });
  return provider;
}

const makeProvider = (config: FinApiConfig, saveUser: (user: { id: string; password: string }) => Promise<void>): FinApi =>
  new FinApi(config, { saveUser, ...(testServer ? { hosts: { access: testServer, form: testServer }, pollMs: 100 } : {}) });

/** Es läuft immer nur ein Bankvorgang. Er überlebt das Sperren nicht. */
async function withBank(busy: NonNullable<BankState['busy']>, work: (session: BankSession) => Promise<string[] | void>): Promise<void> {
  if (running) throw new Error('Es läuft schon ein Vorgang mit der Bank.');
  const controller = new AbortController();
  running = controller;
  setBank({ busy, waiting: false, problems: [] });
  try {
    const problems = await work({
      signal: controller.signal,
      open: (url) => {
        openBankPage(url);
        setBank({ waiting: true });
      },
    });
    setBank({ problems: problems ?? [] });
  } finally {
    running = undefined;
    bankPage = undefined;
    setBank({ busy: undefined, waiting: false });
  }
}

function openBankPage(url: string): void {
  const { protocol, hostname } = new URL(url);
  const trusted = protocol === 'https:' && (hostname === 'finapi.io' || hostname.endsWith('.finapi.io'));
  if (!trusted && !(testServer && url.startsWith(testServer))) throw new BankError('finAPI hat eine unerwartete Adresse geliefert. Sie wurde nicht geöffnet.');
  bankPage = url;
  if (!testServer) void shell.openExternal(url);
}

async function pull(): Promise<void> {
  const api = finapi();
  await apply({ type: 'bank', snapshot: await api.snapshot(hasBankAccounts() ? getData().lastSync : undefined) });
  for (const p of getData().payments) {
    if (p.status !== 'gesendet' || !p.remoteId || !['OPEN', 'PENDING'].includes(p.bankStatus ?? '')) continue;
    try {
      const { status, message } = await api.paymentStatus(p.kind, p.remoteId);
      if (status === p.bankStatus) continue;
      const rejected = status === 'NOT_SUCCESSFUL' || status === 'DISCARDED';
      await apply({ type: 'payment/save', payment: { ...p, bankStatus: status, status: rejected ? 'fehler' : 'gesendet', message: rejected ? (message ?? 'Die Bank hat den Auftrag abgelehnt.') : undefined } });
    } catch {
      // Der nächste Abruf versucht es wieder.
    }
  }
}

const hasBankAccounts = (): boolean => getData().accounts.some((a) => a.source.kind === 'bank');

const findPayment = (id: string): Payment => {
  const p = getData().payments.find((x) => x.id === id);
  if (!p) throw new Error('Diesen Auftrag gibt es nicht mehr.');
  return p;
};

function settle(p: Payment, result: FormOutcome): Payment {
  switch (result.state) {
    case 'fertig': return { ...p, status: 'gesendet', remoteId: result.remoteId, bankStatus: result.bankStatus, message: undefined };
    case 'fehler': return { ...p, status: 'fehler', message: result.message };
    case 'abgebrochen': return { ...p, status: 'entwurf', formId: undefined, message: result.message };
    case 'unklar': return { ...p, status: 'unklar', message: result.message };
  }
}

async function openVault(v: Vault): Promise<Data> {
  vault = v;
  provider = undefined;
  bank = { waiting: false, problems: [] };
  // Eine Freigabe, die beim letzten Mal offen blieb, hat ein unbekanntes Ergebnis.
  for (const p of v.contents.data.payments) {
    if (p.status === 'freigabe') await apply({ type: 'payment/save', payment: { ...p, status: 'unklar', message: 'Die App wurde während der Freigabe beendet. Prüfe den Status, bevor du erneut sendest.' } }, false);
  }
  await v.sweep();
  return v.contents.data;
}

async function lock(): Promise<void> {
  if (!vault) return;
  const closing = vault;
  running?.abort();
  vault = undefined;
  provider = undefined;
  send('locked');
  await closing.close();
}

const checkPassword = (password: string): void => {
  if (password.length < 10) throw new Error('Das Passwort braucht mindestens 10 Zeichen.');
};

type Handlers = { [K in (typeof CALLS)[number]]: Api[K] };

const handlers: Handlers = {
  status: async () => {
    const config = vault?.contents.secrets.finapi;
    return {
      vault: vault ? 'offen' : Vault.exists(vaultPath()) ? 'gesperrt' : 'fehlt',
      finapi: config && { environment: config.environment, clientId: config.clientId },
    };
  },
  create: async (password) => {
    checkPassword(password);
    return openVault(await Vault.create(vaultPath(), password, { data: emptyData(), secrets: {} }));
  },
  unlock: async (password) => openVault(await Vault.open(vaultPath(), password)),
  lock,
  changePassword: async (current, next) => {
    checkPassword(next);
    await opened().changePassword(current, next);
  },
  dispatch: async (action) => {
    // Den Stand eines Auftrags bei der Bank bestimmt nur der Hauptprozess.
    if (action.type === 'bank') throw new Error('Nicht erlaubt.');
    if (action.type === 'payment/save') {
      const old = getData().payments.find((p) => p.id === action.payment.id);
      if (old && !['entwurf', 'fehler'].includes(old.status)) throw new Error('Dieser Auftrag ist schon unterwegs und lässt sich nicht mehr ändern.');
      const { status: _, formId: __, remoteId: ___, bankStatus: ____, ...fields } = action.payment;
      return apply({ type: 'payment/save', payment: { ...fields, status: 'entwurf' } });
    }
    await apply(action, false);
  },
  setFinapi: async ({ environment, clientId, clientSecret }) => {
    const v = opened();
    if (running) throw new Error('Warte, bis der laufende Vorgang mit der Bank fertig ist.');
    const old = v.contents.secrets.finapi;
    const config: FinApiConfig = { environment, clientId: clientId.trim(), clientSecret: clientSecret.trim() };
    if (!config.clientId || !config.clientSecret) throw new Error('Trage Client-ID und Client-Secret ein.');
    const sameClient = old?.environment === environment && old.clientId === config.clientId;
    if (!sameClient && hasBankAccounts()) throw new Error('Trenne zuerst deine Bankkonten. Sie gehören zum bisherigen finAPI-Zugang.');
    if (sameClient) config.user = old.user;
    await makeProvider(config, async () => {}).check();
    v.contents.secrets.finapi = config;
    provider = undefined;
    await v.save();
  },
  connectBank: () => withBank('verbinden', async (s) => {
    await finapi().connect(s);
    await pull();
  }),
  sync: () => withBank('abrufen', async (s) => {
    const problems = await finapi().refresh(s);
    await pull();
    return problems;
  }),
  cancelBank: async () => running?.abort(),
  reopenBankPage: async () => {
    if (bankPage) openBankPage(bankPage);
  },
  removeConnection: async (accountId) => {
    const account = getData().accounts.find((a) => a.id === accountId);
    if (account?.source.kind !== 'bank') throw new Error('Dieses Konto hat keine Bankverbindung.');
    const { connectionId } = account.source;
    await withBank('verbinden', async () => {
      await finapi().disconnect(connectionId);
      for (const a of getData().accounts) {
        if (a.source.kind === 'bank' && a.source.connectionId === connectionId) await apply({ type: 'account/delete', id: a.id });
      }
    });
  },
  send: async (id) => {
    const payment = findPayment(id);
    if (payment.status !== 'entwurf' && payment.status !== 'fehler') throw new Error('Dieser Auftrag wurde schon gesendet.');
    const problems = paymentProblems(payment, getData());
    if (problems.length) throw new Error(problems.join(' '));
    const { source } = getData().accounts.find((a) => a.id === payment.accountId)!;
    if (source.kind === 'demo') {
      return apply({ type: 'payment/save', payment: { ...payment, status: 'gesendet', message: 'Demo: Dieser Auftrag ging an keine Bank.' } });
    }
    if (source.kind !== 'bank') return;
    await withBank('senden', async (s) => {
      const v = opened();
      let current: Payment = payment;
      const store = async (next: Payment) => {
        current = next;
        // Auch wenn inzwischen gesperrt wurde, muss der Stand auf die Platte.
        v.contents.data = reduce(v.contents.data, { type: 'payment/save', payment: next });
        await v.save();
        if (vault === v) send('data', v.contents.data);
      };
      const result = await finapi().submit(payment, source.remoteId, s, (formId) => store({ ...payment, status: 'freigabe', formId, message: undefined }));
      if (vault === v) await store(settle(current, result));
    });
  },
  checkPayment: async (id) => {
    const p = findPayment(id);
    if (p.status !== 'unklar' || !p.formId) throw new Error('Für diesen Auftrag gibt es nichts zu prüfen.');
    await apply({ type: 'payment/save', payment: settle(p, await finapi().checkForm(p.formId, p.kind)) });
  },
  saveFile: async (name, bytes) => {
    opened();
    const { filePath } = await dialog.showSaveDialog(window!, { defaultPath: name });
    if (!filePath) return false;
    await writeFile(filePath, bytes);
    return true;
  },
  addStatement: (id, bytes) => opened().writeFile(id, bytes),
  readStatement: (id) => opened().readFile(id),
  deleteStatement: async (id) => {
    await apply({ type: 'statement/delete', id });
    await opened().deleteFile(id);
  },
  backup: async () => {
    const v = opened();
    const { filePath } = await dialog.showSaveDialog(window!, { defaultPath: `HoneyHoney ${new Date().toISOString().slice(0, 10)}.honeybackup` });
    if (!filePath) return false;
    await v.backup(filePath);
    return true;
  },
  restore: async (password) => {
    if (vault) throw new Error('Sperre zuerst den Tresor.');
    const { filePaths } = await dialog.showOpenDialog(window!, { filters: [{ name: 'HoneyHoney-Sicherung', extensions: ['honeybackup'] }], properties: ['openFile'] });
    return filePaths[0] ? openVault(await Vault.restore(filePaths[0], vaultPath(), password)) : undefined;
  },
};

for (const name of CALLS) {
  ipcMain.handle(name, async (event, ...args) => {
    if (event.senderFrame !== window?.webContents.mainFrame) return { error: 'Nicht erlaubt.' };
    try {
      return { value: await (handlers[name] as (...a: unknown[]) => Promise<unknown>)(...args) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  });
}

/** Sperrt nach Untätigkeit am ganzen Rechner. Ein offener Bankvorgang hält den Tresor offen. */
function watchIdle(): void {
  setInterval(() => {
    const minutes = vault?.contents.data.settings.autoLockMinutes;
    if (minutes && !running && powerMonitor.getSystemIdleTime() >= minutes * 60) void lock();
  }, 10_000);
  powerMonitor.on('lock-screen', () => { if (!running) void lock(); });
  powerMonitor.on('suspend', () => { if (!running) void lock(); });
}

function createWindow(): void {
  window = new BrowserWindow({
    width: 1280, height: 820, minWidth: 940, minHeight: 600, show: false,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, plugins: true },
  });
  window.once('ready-to-show', () => window?.show());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (e) => e.preventDefault());
  void window.loadFile(join(__dirname, 'ui', 'index.html'));
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => window?.focus());
  void app.whenReady().then(() => {
    electronSession.defaultSession.setPermissionRequestHandler((_, __, done) => done(false));
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: 'appMenu' },
      { label: 'Ablage', submenu: [{ label: 'Tresor sperren', accelerator: 'CmdOrCtrl+L', click: () => void lock() }, { role: 'close' }] },
      { role: 'editMenu' },
      { label: 'Darstellung', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] },
      { role: 'windowMenu' },
    ]));
    createWindow();
    watchIdle();
    app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
  });
  app.on('window-all-closed', () => { void lock().finally(() => { if (process.platform !== 'darwin') app.quit(); }); });
}
