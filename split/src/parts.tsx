import { useState, type FormEvent, type ReactNode } from 'react';
import { defaultCategories } from '../../src/core/categories.ts';
import { formatMoney } from '../../src/core/format.ts';
import { explain } from './data.ts';
import i_add from '@material-symbols/svg-400/rounded/add.svg?raw';
import i_back from '@material-symbols/svg-400/rounded/arrow_back.svg?raw';
import i_next from '@material-symbols/svg-400/rounded/chevron_right.svg?raw';
import i_group from '@material-symbols/svg-400/rounded/group.svg?raw';
import i_offline from '@material-symbols/svg-400/rounded/cloud_off.svg?raw';
import i_share from '@material-symbols/svg-400/rounded/ios_share.svg?raw';
import i_close from '@material-symbols/svg-400/rounded/close.svg?raw';
import i_swap from '@material-symbols/svg-400/rounded/sync_alt.svg?raw';
import i_income from '@material-symbols/svg-400/rounded/savings.svg?raw';
import i_receipt from '@material-symbols/svg-400/rounded/receipt_long.svg?raw';
import i_home from '@material-symbols/svg-400/rounded/home.svg?raw';
import i_food from '@material-symbols/svg-400/rounded/shopping_basket.svg?raw';
import i_travel from '@material-symbols/svg-400/rounded/commute.svg?raw';
import i_fun from '@material-symbols/svg-400/rounded/interests.svg?raw';
import i_shield from '@material-symbols/svg-400/rounded/shield.svg?raw';

const ICONS = {
  add: i_add, back: i_back, next: i_next, group: i_group, offline: i_offline, share: i_share, close: i_close, ausgleich: i_swap, einnahme: i_income,
  receipt: i_receipt, wohnen: i_home, leben: i_food, mobil: i_travel, freizeit: i_fun, vorsorge: i_shield,
};
export type IconName = keyof typeof ICONS;

/** Material Symbols von Google (Apache-Lizenz 2.0). */
export function Icon({ name }: { name: IconName }) {
  return <span className="icon" aria-hidden dangerouslySetInnerHTML={{ __html: ICONS[name] }} />;
}

/** Dieselben Kategorien wie in HoneyHoney, ohne die, die bei geteilten Kosten nicht vorkommen. */
export const CATEGORIES = defaultCategories().filter((c) => !['einkommen', 'abgaben', 'umbuchung', 'sparen'].includes(c.id) && !['einkommen', 'abgaben'].includes(c.parentId ?? ''));
export const categoryName = (id: string): string => CATEGORIES.find((c) => c.id === id)?.name ?? id;
export function categoryIcon(id: string | null): IconName {
  const top = CATEGORIES.find((c) => c.id === id)?.parentId ?? id ?? '';
  return top in ICONS ? (top as IconName) : 'receipt';
}

/** Mit Vorzeichen und Farbe nur dort, wo es um den eigenen Stand geht. */
export function Money({ cents, signed }: { cents: number; signed?: boolean }) {
  return <span className={`money${signed && cents ? (cents > 0 ? ' plus' : ' minus') : ''}`}>{signed && cents > 0 ? '+' : ''}{formatMoney(cents)}</span>;
}

export function Page({ title, back, action, children }: { title: string; back?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <>
      <header className="bar">
        {back !== undefined && <a className="round" href={back} aria-label="Zurück"><Icon name="back" /></a>}
        <h1>{title}</h1>
        {action}
      </header>
      <main>{children}</main>
    </>
  );
}

/** Führt etwas aus, das Netz braucht: sperrt solange und zeigt, was schiefging. */
export function useAction(): { busy: boolean; problem?: string; run: (work: () => Promise<void>) => void } {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  return {
    busy, problem,
    run: (work) => {
      if (busy) return;
      setBusy(true);
      setProblem(undefined);
      work().catch((e: unknown) => setProblem(explain(e))).finally(() => setBusy(false));
    },
  };
}

export const Problem = ({ text }: { text?: string }) => (text ? <p className="problem" role="alert">{text}</p> : null);

export const onSubmit = (work: () => void) => (e: FormEvent) => {
  e.preventDefault();
  work();
};
