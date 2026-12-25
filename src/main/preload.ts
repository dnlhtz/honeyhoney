import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { CALLS } from './api.ts';

const on = (channel: string) => (listener: (value: unknown) => void) => {
  const handler = (_: unknown, value: unknown) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

/** Fehler kommen als Wert zurück, weil Electron Meldungen aus `invoke` sonst mit technischem Vorspann versieht. */
const call = (name: string) => async (...args: unknown[]) => {
  const result = (await ipcRenderer.invoke(name, ...args)) as { value?: unknown; error?: string };
  if (result.error !== undefined) throw new Error(result.error);
  return result.value;
};

contextBridge.exposeInMainWorld('honey', {
  ...Object.fromEntries(CALLS.map((name) => [name, call(name)])),
  pathOf: (file: File) => webUtils.getPathForFile(file),
  onData: on('data'),
  onBank: on('bank'),
  onLocked: on('locked'),
});
