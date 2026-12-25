import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, powerMonitor, session as electronSession, shell } from 'electron';
import { writeFile } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Data, Payment } from '../core/types.ts';
import { emptyData, reduce, type Action } from '../core/store.ts';
import { paymentProblems } from '../core/payments.ts';
import { EnableBanking, type EnableBankingConfig } from '../bank/enablebanking.ts';
import { Fints, type FintsClient } from '../bank/fints.ts';
import { BankError, type BankProvider, type BankSession, type PaymentOutcome } from '../bank/provider.ts';
import { fetchQuotes } from '../quotes/yahoo.ts';
import { quoteWishes } from '../core/depot.ts';
import { today } from '../core/dates.ts';
import { MCP_PORT, startMcp } from '../mcp/http.ts';
import { Vault } from './vault.ts';
import { CALLS, type Api, type BankState, type MatchResult, type McpInfo, type ReceiptSource } from './api.ts';
import { readReceipt } from './ai.ts';
import { matchReceipt } from '../core/receipts.ts';
import { addBytes, addFromPath, assignedPath, inbox, moveFromInbox, readInbox, release } from './receipts.ts';

// Tests bekommen ein eigenes Verzeichnis und einen Ersatzserver. In der fertigen App ist beides abgeschaltet.
const testDir = app.isPackaged ? undefined : process.env.HONEY_DIR;
const testServer = app.isPackaged ? undefined : process.env.HONEY_BANK;
const testQuotes = app.isPackaged ? undefined : process.env.HONEY_QUOTES;
/** Ein Modul, das in Tests die Verbindung zur Bank über FinTS ersetzt. */
const testFints = app.isPackaged ? undefined : process.env.HONEY_FINTS;
/** Ersetzt in Tests den Dialog, mit dem der Belegordner gewählt wird. */
/** Ersetzt in Tests die Adresse von Claude. */
const testAi = testDir ? process.env.HONEY_AI : undefined;
const testReceipts = testDir ? process.env.HONEY_RECEIPTS : undefined;
let fakeFints: ((config: unknown) => FintsClient) | undefined;
// Die Oberfläche ist deutsch, also auch Datumsfelder und PDF-Ansicht.
app.commandLine.appendSwitch('lang', 'de');
if (testDir) app.setPath('userData', testDir);
const vaultPath = (): string => join(app.getPath('userData'), 'tresor', 'tresor.honey');

let window: BrowserWindow | undefined;
let vault: Vault | undefined;
let provider: BankProvider | undefined;
let direct: Fints | undefined;
/** Die offene Rückfrage der Bank und wohin die Antwort geht. */
let asked: ((value: string) => void) | undefined;
let bank: BankState = { waiting: false, problems: [] };
let running: AbortController | undefined;
let quoting: Promise<{ updated: number; missing: number; problems: string[] }> | undefined;
/** Die offene Bankseite und wohin ihre Antwort geht. */
let bankPage: { url: string; answer(address: URL): void } | undefined;

const send = (channel: string, value?: unknown): void => {
  if (window && !window.isDestroyed()) window.webContents.send(channel, value);
};

function opened(): Vault {
  if (!vault) throw new Error('Der Tresor ist gesperrt.');
  return vault;
}

const getData = (): Data => opened().contents.data;

function receiptFolder(): string {
  const folder = getData().settings.receiptFolder;
  if (!folder) throw new Error('Es ist noch kein Belegordner gewählt. Wähle ihn in HoneyHoney unter „Belege“.');
  return folder;
}

/** Legt die Datei unter „_zugeordnet“ ab und merkt sie am Umsatz. */
async function attachReceipt(txId: string, source: ReceiptSource, by: 'hand' | 'ki' | 'assistent'): Promise<string> {
  const tx = getData().transactions.find((t) => t.id === txId);
  if (!tx) throw new Error('Diesen Umsatz gibt es nicht.');
  const folder = receiptFolder();
  const file = 'inbox' in source ? await moveFromInbox(folder, source.inbox, tx)
    : 'path' in source ? await addFromPath(folder, source.path, tx)
    : await addBytes(folder, source.name, source.bytes, tx);
  await apply({ type: 'receipt/add', receipt: { id: randomUUID(), txId, file, addedAt: new Date().toISOString(), by } });
  return file;
}

const mcpPort = testDir && process.env.HONEY_MCP_PORT ? Number(process.env.HONEY_MCP_PORT) : MCP_PORT;
let mcpServer: Server | undefined;
let mcpProblem: string | undefined;

const mcpInfo = (): McpInfo => ({ running: !!mcpServer, url: `http://localhost:${mcpPort}/mcp`, token: vault?.contents.secrets.mcpToken, problem: mcpProblem });

/** Der Server läuft nur bei offenem Tresor und nur, wenn er in den Einstellungen eingeschaltet ist. */
async function syncMcp(): Promise<void> {
  const wanted = !!vault?.contents.data.settings.mcp;
  if (!wanted && mcpServer) {
    mcpServer.close();
    mcpServer.closeAllConnections();
    mcpServer = undefined;
  }
  if (!wanted || mcpServer) return;
  const v = vault!;
  if (!v.contents.secrets.mcpToken) {
    v.contents.secrets.mcpToken = randomBytes(32).toString('base64url');
    await v.save();
  }
  try {
    // Zahlungen, Bankzugänge und Einstellungen erreicht ein Assistent nicht: Der Server kennt nur seine eigenen Werkzeuge.
    mcpServer = await startMcp({
      data: getData, dispatch: (action) => apply(action), version: app.getVersion(),
      receipts: { inbox: async () => inbox(receiptFolder()), read: async (name) => readInbox(receiptFolder(), name), attach: (name, txId) => attachReceipt(txId, { inbox: name }, 'assistent') },
    }, () => vault?.contents.secrets.mcpToken, mcpPort);
    mcpProblem = undefined;
  } catch (e) {
    mcpProblem = (e as Error).message;
  }
}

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

function access(): BankProvider {
  const v = opened();
  const config = v.contents.secrets.enableBanking;
  if (!config) throw new Error('Hinterlege zuerst deinen Bankzugang in den Einstellungen.');
  provider ??= new EnableBanking(config, {
    host: testServer,
    saveLinks: async (links) => {
      v.contents.secrets.enableBanking = { ...config, links };
      await v.save();
    },
  });
  return provider;
}

function fints(): Fints {
  const v = opened();
  const config = v.contents.secrets.fints;
  if (!config?.productId) throw new Error('Trage zuerst deine FinTS-Registrierungsnummer in den Einstellungen ein.');
  direct ??= new Fints(config, {
    version: app.getVersion(),
    client: fakeFints,
    save: async (connections) => {
      v.contents.secrets.fints = { ...config, connections };
      await v.save();
    },
  });
  return direct;
}

/** Es läuft immer nur ein Bankvorgang. Er überlebt das Sperren nicht. */
async function withBank(busy: NonNullable<BankState['busy']>, work: (session: BankSession) => Promise<string[] | void>): Promise<void> {
  if (running) throw new Error('Es läuft schon ein Vorgang mit der Bank.');
  const controller = new AbortController();
  running = controller;
  setBank({ busy, waiting: false, problems: [] });
  try {
    const problems = await work({
      signal: controller.signal,
      ask: (question) => new Promise<string>((resolve, reject) => {
        const stop = () => reject(new BankError('Du hast den Vorgang beendet.'));
        if (controller.signal.aborted) return stop();
        controller.signal.addEventListener('abort', stop, { once: true });
        asked = (value) => {
          controller.signal.removeEventListener('abort', stop);
          asked = undefined;
          setBank({ question: undefined });
          resolve(value);
        };
        setBank({ question });
      }),
      authorize: (url) => new Promise<URL>((resolve, reject) => {
        const stop = () => reject(new BankError('Du hast das Warten auf die Bank beendet.'));
        if (controller.signal.aborted) return stop();
        controller.signal.addEventListener('abort', stop, { once: true });
        openBankPage(url);
        bankPage = {
          url,
          answer: (address) => {
            controller.signal.removeEventListener('abort', stop);
            bankPage = undefined;
            setBank({ waiting: false });
            resolve(address);
          },
        };
        setBank({ waiting: true });
      }),
    });
    setBank({ problems: problems ?? [] });
  } finally {
    running = undefined;
    bankPage = undefined;
    asked = undefined;
    setBank({ busy: undefined, waiting: false, question: undefined });
  }
}

function openBankPage(url: string): void {
  const { protocol, hostname } = new URL(url);
  const trusted = protocol === 'https:' && (hostname === 'enablebanking.com' || hostname.endsWith('.enablebanking.com'));
  if (!trusted && !(testServer && url.startsWith(testServer))) throw new BankError('Enable Banking hat eine unerwartete Adresse geliefert. Sie wurde nicht geöffnet.');
  if (!testServer) void shell.openExternal(url);
}

/** Holt neue Umsätze, ohne `only` von allen Banken. */
async function pull(session: BankSession, only?: { provider: 'enablebanking' | 'fints'; id: string }): Promise<string[]> {
  const { secrets } = opened().contents;
  const sources = [
    ...(secrets.enableBanking && (only ? only.provider === 'enablebanking' : secrets.enableBanking.links.length) ? [access()] : []),
    ...(secrets.fints && (only ? only.provider === 'fints' : secrets.fints.connections.length) ? [fints()] : []),
  ];
  if (!sources.length) throw new Error('Verbinde zuerst eine Bank.');
  const problems: string[] = [];
  for (const source of sources) {
    const updated = new Map(getData().accounts.map((a) => [a.id, a.updatedAt]));
    const result = await source.fetch((id) => updated.get(id), session, only?.id);
    await apply({ type: 'bank', snapshot: result.snapshot });
    problems.push(...result.problems);
  }
  return problems;
}

/** Fragt offene Überweisungen nach. Manche Banken melden nie einen Abschluss, deshalb nur zwei Wochen lang. */
async function checkPending(): Promise<void> {
  const oldest = new Date(Date.now() - 14 * 86_400_000).toISOString();
  for (const p of getData().payments) {
    if (p.status !== 'gesendet' || !p.pending || !p.remoteId || p.createdAt < oldest) continue;
    try {
      const result = await access().paymentStatus(p.remoteId);
      if (result.state === 'fehler' || (result.state === 'fertig' && !result.pending)) await apply({ type: 'payment/save', payment: settle(p, result) });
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

function settle(p: Payment, result: PaymentOutcome): Payment {
  switch (result.state) {
    case 'fertig': return { ...p, status: 'gesendet', pending: result.pending, message: undefined };
    case 'fehler': return { ...p, status: 'fehler', pending: undefined, message: result.message };
    case 'unklar': return { ...p, status: 'unklar', message: result.message };
  }
}

async function openVault(v: Vault): Promise<Data> {
  vault = v;
  // Ältere Tresore kennen neuere Felder noch nicht.
  v.contents.data = { ...emptyData(), ...v.contents.data };
  provider = undefined;
  direct = undefined;
  bank = { waiting: false, problems: [] };
  // Eine Freigabe, die beim letzten Mal offen blieb, hat ein unbekanntes Ergebnis.
  for (const p of v.contents.data.payments) {
    if (p.status === 'freigabe') await apply({ type: 'payment/save', payment: { ...p, status: 'unklar', message: 'Die App wurde während der Freigabe beendet. Prüfe den Status, bevor du erneut sendest.' } }, false);
  }
  await v.sweep();
  await syncMcp();
  return v.contents.data;
}

async function lock(): Promise<void> {
  if (!vault) return;
  const closing = vault;
  running?.abort();
  vault = undefined;
  provider = undefined;
  direct = undefined;
  await syncMcp();
  send('locked');
  await closing.close();
}

const checkPassword = (password: string): void => {
  if (password.length < 10) throw new Error('Das Passwort braucht mindestens 10 Zeichen.');
};

type Handlers = { [K in (typeof CALLS)[number]]: Api[K] };

const handlers: Handlers = {
  status: async () => {
    const config = vault?.contents.secrets.enableBanking;
    return {
      vault: vault ? 'offen' : Vault.exists(vaultPath()) ? 'gesperrt' : 'fehlt',
      access: config && { applicationId: config.applicationId, redirectUrl: config.redirectUrl },
      fints: vault?.contents.secrets.fints && { productId: vault.contents.secrets.fints.productId },
      aiKey: !!vault?.contents.secrets.aiKey,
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
      const { status: _, remoteId: __, pending: ___, ...fields } = action.payment;
      return apply({ type: 'payment/save', payment: { ...fields, status: 'entwurf' } });
    }
    await apply(action, false);
    if (action.type === 'settings') await syncMcp();
  },
  setAccess: async ({ applicationId, privateKey, redirectUrl }) => {
    const v = opened();
    if (running) throw new Error('Warte, bis der laufende Vorgang mit der Bank fertig ist.');
    const old = v.contents.secrets.enableBanking;
    const same = old?.applicationId === applicationId.trim();
    const key = privateKey?.trim() || (same ? old.privateKey : undefined);
    if (!applicationId.trim() || !key) throw new Error('Trage die Anwendungs-ID ein und wähle die Schlüsseldatei.');
    if (!URL.canParse(redirectUrl.trim()) || new URL(redirectUrl.trim()).protocol !== 'https:') throw new Error('Die Rückkehradresse muss mit https:// beginnen.');
    if (!same && hasBankAccounts()) throw new Error('Trenne zuerst deine Bankkonten. Sie gehören zur bisherigen Anwendung.');
    const config: EnableBankingConfig = { applicationId: applicationId.trim(), privateKey: key, redirectUrl: redirectUrl.trim(), links: same ? old.links : [] };
    await new EnableBanking(config, { host: testServer, saveLinks: async () => {} }).check();
    v.contents.secrets.enableBanking = config;
    provider = undefined;
    await v.save();
  },
  setFints: async (productId) => {
    const v = opened();
    if (running) throw new Error('Warte, bis der laufende Vorgang mit der Bank fertig ist.');
    const id = productId.trim();
    if (!id && v.contents.secrets.fints?.connections.length) throw new Error('Trenne zuerst die Banken, die direkt verbunden sind.');
    v.contents.secrets.fints = id ? { productId: id, connections: v.contents.secrets.fints?.connections ?? [] } : undefined;
    direct = undefined;
    await v.save();
  },
  connectFints: (login) => withBank('verbinden', async (s) => pull(s, { provider: 'fints', id: await fints().connect(login, s) })),
  answerBank: async (value) => {
    if (!asked) throw new Error('Gerade wartet keine Rückfrage der Bank.');
    asked(value);
  },
  banks: (country) => access().banks(country),
  connectBank: (chosen, business) => withBank('verbinden', async (s) => pull(s, { provider: 'enablebanking', id: await access().connect(chosen, business, s) })),
  sync: () => withBank('abrufen', async (s) => {
    const problems = await pull(s);
    await checkPending();
    return problems;
  }),
  finishBankPage: async () => {
    if (!bankPage) throw new Error('Gerade wartet keine Bankseite.');
    const text = (await clipboard.readText()).trim();
    const expected = opened().contents.secrets.enableBanking?.redirectUrl;
    if (!expected || !text.startsWith(expected) || !URL.canParse(text)) throw new Error(`In der Zwischenablage liegt nicht die richtige Adresse. Sie beginnt mit ${expected}`);
    // Der Code darin gilt nur einmal, soll aber trotzdem nicht liegen bleiben.
    await clipboard.clear();
    bankPage.answer(new URL(text));
  },
  cancelBank: async () => running?.abort(),
  reopenBankPage: async () => {
    if (bankPage) openBankPage(bankPage.url);
  },
  removeConnection: async (accountId) => {
    const account = getData().accounts.find((a) => a.id === accountId);
    if (account?.source.kind !== 'bank') throw new Error('Dieses Konto hat keine Bankverbindung.');
    const { connectionId, provider: kind } = account.source;
    await withBank('verbinden', async () => {
      await (kind === 'fints' ? fints() : access()).disconnect(connectionId);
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
    const { source, iban } = getData().accounts.find((a) => a.id === payment.accountId)!;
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
      const result = await (source.provider === 'fints' ? fints() : access()).submit(payment, iban!, source.connectionId, s, (remoteId) => store({ ...payment, status: 'freigabe', remoteId, message: undefined }));
      if (vault === v) await store(settle(current, result));
    });
  },
  checkPayment: async (id) => {
    const p = findPayment(id);
    if (p.status !== 'unklar' || !p.remoteId) throw new Error('Für diesen Auftrag gibt es nichts zu prüfen.');
    const source = getData().accounts.find((a) => a.id === p.accountId)?.source;
    if (source?.kind !== 'bank' || source.provider !== 'fints') return apply({ type: 'payment/save', payment: settle(p, await access().paymentStatus(p.remoteId)) });
    // FinTS kennt keine Statusabfrage. Die Referenz steht aber im Umsatz, sobald die Bank gebucht hat.
    await withBank('abrufen', async (s) => {
      const problems = await pull(s, { provider: 'fints', id: source.connectionId });
      const booked = getData().transactions.some((t) => t.accountId === p.accountId && t.endToEndId === p.remoteId);
      await apply({ type: 'payment/save', payment: booked ? { ...p, status: 'gesendet', pending: false, message: undefined }
        : { ...p, message: 'In den Umsätzen steht die Überweisung noch nicht. Das heißt nicht, dass sie nicht ausgeführt wurde: Manche Banken buchen erst am nächsten Werktag. Sieh im Zweifel in der App deiner Bank nach.' } });
      return problems;
    });
  },
  updateQuotes: () => {
    const v = opened();
    // Zwei Abrufe gleichzeitig wären nur doppelte Last für die Kursquelle.
    quoting ??= (async () => {
      const { wanted, missing } = quoteWishes(v.contents.data.trades, v.contents.data.symbols);
      if (!wanted.length) return { updated: 0, missing, problems: [] };
      const { quotes, symbols, problems } = await fetchQuotes(wanted, today(), testQuotes ? { host: testQuotes } : { pauseMs: 250 });
      if (vault !== v) throw new Error('Der Tresor wurde gesperrt, bevor die Kurse da waren.');
      if (symbols.length) await apply({ type: 'quote/fetched', quotes, symbols, at: new Date().toISOString() });
      return { updated: symbols.length, missing, problems };
    })().finally(() => { quoting = undefined; });
    return quoting;
  },
  mcp: async () => {
    opened();
    return mcpInfo();
  },
  renewMcpToken: async () => {
    const v = opened();
    v.contents.secrets.mcpToken = randomBytes(32).toString('base64url');
    await v.save();
    return mcpInfo();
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
  chooseReceiptFolder: async () => {
    const v = opened();
    const folder = testReceipts ?? (await dialog.showOpenDialog(window!, { title: 'Belegordner wählen', properties: ['openDirectory', 'createDirectory'] })).filePaths[0];
    if (!folder) return false;
    await apply({ type: 'settings', settings: { ...v.contents.data.settings, receiptFolder: folder } });
    return true;
  },
  receiptInbox: async () => (getData().settings.receiptFolder ? inbox(receiptFolder()) : []),
  attachReceipt: async (txId, source) => { await attachReceipt(txId, source, 'hand'); },
  removeReceipt: async (id) => {
    const receipt = getData().receipts.find((r) => r.id === id);
    if (!receipt) return;
    await release(receiptFolder(), receipt.file);
    await apply({ type: 'receipt/remove', id });
  },
  setAi: async ({ kind, model, url, key }) => {
    const v = opened();
    const address = kind === 'lokal' ? url?.trim() : undefined;
    if (address && !/^https?:\/\/[^\s]+$/.test(address)) throw new Error('Die Adresse des lokalen Modells beginnt mit http:// oder https://.');
    if (!model.trim()) throw new Error('Der Name des Modells fehlt.');
    if (key !== undefined) v.contents.secrets.aiKey = key.trim() || undefined;
    await apply({ type: 'settings', settings: { ...v.contents.data.settings, ai: { kind, model: model.trim(), url: address || undefined } } });
  },
  matchReceipt: async (name): Promise<MatchResult> => {
    const v = opened();
    const ai = v.contents.data.settings.ai;
    if (!ai) throw new Error('Stelle zuerst unter „Belege“ ein, welche KI die Belege lesen soll.');
    const folder = receiptFolder();
    const { type, bytes } = await readInbox(folder, name);
    const facts = await readReceipt({ ...ai, key: v.contents.secrets.aiKey }, { name, type, bytes }, ai.kind === 'anthropic' ? testAi : undefined);
    if (vault !== v) throw new Error('Der Tresor wurde gesperrt, bevor die Antwort da war.');
    const match = matchReceipt(facts, getData().transactions, getData().receipts);
    if (match.tx) await attachReceipt(match.tx.id, { inbox: name }, 'ki');
    return { file: name, facts, txId: match.tx?.id, why: match.why };
  },
  openReceipt: async (id) => {
    const receipt = getData().receipts.find((r) => r.id === id);
    if (!receipt) throw new Error('Diesen Beleg gibt es nicht mehr.');
    const problem = testDir ? '' : await shell.openPath(assignedPath(receiptFolder(), receipt.file));
    if (problem) throw new Error('Die Datei ließ sich nicht öffnen. Liegt sie noch im Belegordner unter „_zugeordnet“?');
  },
  openReceiptFolder: async () => {
    const problem = testDir ? '' : await shell.openPath(receiptFolder());
    if (problem) throw new Error('Der Belegordner ließ sich nicht öffnen.');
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
  void app.whenReady().then(async () => {
    if (testFints) fakeFints = ((await import(pathToFileURL(testFints).href)) as { client: typeof fakeFints }).client;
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
