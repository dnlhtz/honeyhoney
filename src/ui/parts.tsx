import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { Category } from '../core/types.ts';
import { formatMoney, parseAmount, plainAmount } from '../core/format.ts';
import { categoryTree, rootOf } from '../core/categories.ts';
import { useStore } from './state.tsx';
import { Icon } from './icons.tsx';

export function Money({ cents, currency, tone = false }: { cents: number; currency?: string; tone?: boolean }) {
  return <span className={`money${tone && cents > 0 ? ' plus' : ''}`}>{formatMoney(cents, currency)}</span>;
}

export function Dialog({ title, onClose, children, wide }: { title: string; onClose(): void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const label = useId();
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog ref={ref} className={wide ? 'wide' : undefined} aria-labelledby={label} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <header>
        <h2 id={label}>{title}</h2>
        <button className="quiet" onClick={onClose} aria-label="Schließen"><Icon name="close" /></button>
      </header>
      {children}
    </dialog>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="field">
      <label>
        <span>{label}</span>
        {children}
      </label>
      {hint && <small>{hint}</small>}
    </div>
  );
}

/** Betragsfeld: hält den getippten Text und meldet Cent. */
export function AmountInput({ value, onChange, signed, ...rest }: { value?: number; onChange(cents: number | undefined): void; signed?: boolean; 'aria-label'?: string; autoFocus?: boolean }) {
  const [text, setText] = useState(value === undefined ? '' : plainAmount(value));
  const last = useRef(value);
  useEffect(() => {
    if (value !== last.current) {
      last.current = value;
      setText(value === undefined ? '' : plainAmount(value));
    }
  }, [value]);
  const parsed = parseAmount(text);
  const invalid = text.trim() !== '' && (parsed === undefined || (!signed && parsed < 0));
  return (
    <input
      {...rest}
      className="amount"
      inputMode="decimal"
      placeholder="0,00"
      value={text}
      aria-invalid={invalid || undefined}
      onChange={(e) => {
        setText(e.target.value);
        const cents = parseAmount(e.target.value);
        last.current = cents !== undefined && (signed || cents >= 0) ? cents : undefined;
        onChange(last.current);
      }}
      onBlur={() => { if (!invalid && parsed !== undefined) setText(plainAmount(parsed)); }}
    />
  );
}

export function CategorySelect({ value, onChange, empty = 'Ohne Kategorie', label = 'Kategorie' }: { value?: string; onChange(id: string | undefined): void; empty?: string; label?: string }) {
  const { data } = useStore();
  return (
    <select aria-label={label} value={value ?? ''} onChange={(e) => onChange(e.target.value || undefined)}>
      <option value="">{empty}</option>
      {categoryTree(data.categories).map(({ category, depth }) => (
        <option key={category.id} value={category.id}>{'\u2003'.repeat(depth)}{category.name}</option>
      ))}
    </select>
  );
}

export const seriesColor = (slot: number): string => `var(--series-${(slot % 8) + 1})`;

export function CategoryName({ id, categories }: { id?: string; categories: Map<string, Category> }) {
  const category = id ? categories.get(id) : undefined;
  if (!category) return <span className="muted">Ohne Kategorie</span>;
  return (
    <span className="category">
      <i style={{ background: seriesColor(rootOf(categories, category.id)!.color) }} />
      {category.name}
    </span>
  );
}

/** Zweimal klicken statt Rückfragefenster. */
export function ConfirmButton({ children, confirm, onConfirm }: { children: ReactNode; confirm: string; onConfirm(): void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(timer);
  }, [armed]);
  return (
    <button type="button" className={armed ? 'danger' : 'quiet'} onClick={() => (armed ? onConfirm() : setArmed(true))}>
      {armed ? confirm : children}
    </button>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <h2>{title}</h2>
      {children}
    </div>
  );
}
