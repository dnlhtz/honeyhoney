import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Data } from '../core/types.ts';
import { reduce, type Action } from '../core/store.ts';
import type { Api, BankState } from '../main/api.ts';
import { Icon } from './icons.tsx';

declare global {
  interface Window {
    honey: Api;
  }
}

export const api = window.honey;

interface Store {
  data: Data;
  dispatch(action: Action): Promise<void>;
  bank: BankState;
  /** Führt etwas aus und zeigt einen Fehler als Meldung. Liefert, ob es geklappt hat. */
  attempt(work: () => Promise<unknown>, success?: string): Promise<boolean>;
}

const StoreContext = createContext<Store | undefined>(undefined);

export function useStore(): Store {
  const store = useContext(StoreContext);
  if (!store) throw new Error('StoreProvider fehlt');
  return store;
}

export function StoreProvider({ initial, children }: { initial: Data; children: ReactNode }) {
  const [data, setData] = useState(initial);
  const [bank, setBank] = useState<BankState>({ waiting: false, problems: [] });
  const [toast, setToast] = useState<{ text: string; error: boolean }>();
  const pending = useRef<Action[]>([]);

  // Ein Stand vom Hauptprozess kann eigene, noch laufende Änderungen nicht kennen: hier wieder draufrechnen.
  useEffect(() => api.onData((next) => setData(pending.current.reduce(reduce, next))), []);
  useEffect(() => api.onBank(setBank), []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(undefined), toast.error ? 9000 : 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  const dispatch = useCallback(async (action: Action) => {
    pending.current = [...pending.current, action];
    setData((d) => reduce(d, action));
    try {
      await api.dispatch(action);
    } catch (e) {
      setToast({ text: `Nicht gespeichert: ${(e as Error).message}`, error: true });
      throw e;
    } finally {
      pending.current = pending.current.filter((a) => a !== action);
    }
  }, []);

  const attempt = useCallback(async (work: () => Promise<unknown>, success?: string) => {
    try {
      const result = await work();
      if (success && result !== false) setToast({ text: success, error: false });
      return result !== false;
    } catch (e) {
      setToast({ text: (e as Error).message, error: true });
      return false;
    }
  }, []);

  const store = useMemo(() => ({ data, dispatch, bank, attempt }), [data, dispatch, bank, attempt]);
  return (
    <StoreContext.Provider value={store}>
      {children}
      {toast && (
        <div key={toast.text} popover="manual" ref={(el) => el?.showPopover()} className={`toast${toast.error ? ' error' : ''}`} role={toast.error ? 'alert' : 'status'}>
          <span>{toast.text}</span>
          <button onClick={() => setToast(undefined)} aria-label="Meldung schließen"><Icon name="close" /></button>
        </div>
      )}
    </StoreContext.Provider>
  );
}

export const newId = (): string => crypto.randomUUID();
