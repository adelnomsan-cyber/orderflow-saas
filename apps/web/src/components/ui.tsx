import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';
import { isApiError } from '../lib/session';
import { t, translationKeys } from '../lib/i18n';

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-2xl bg-surface p-4 shadow-sm ring-1 ring-line ${className}`}>{children}</div>;
}

export function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-ink">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'ghost' | 'danger' };

export function Button({ variant = 'primary', className = '', ...props }: ButtonProps) {
  const styles: Record<string, string> = {
    // Disabled state is a quiet grey, not a washed-out version of the brand colour: a pale
    // blue button reads as "broken" rather than "not yet".
    primary: 'bg-brand text-app hover:opacity-90 disabled:bg-surface-2 disabled:text-muted',
    ghost: 'bg-surface text-ink ring-1 ring-line hover:bg-app disabled:bg-surface-2 disabled:text-muted',
    danger: 'bg-red-600 text-white hover:bg-red-700 disabled:bg-surface-2 disabled:text-muted dark:bg-red-500 dark:text-slate-950',
  };
  return (
    <button
      {...props}
      className={`inline-flex min-h-11 items-center justify-center rounded-xl px-4 text-sm font-medium transition disabled:cursor-not-allowed ${styles[variant]} ${className}`}
    />
  );
}

export function Field({ label, hint, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string }) {
  const id = props.id ?? props.name ?? label.toLowerCase().replace(/\s+/g, '-');
  return (
    <label className="block space-y-1" htmlFor={id}>
      <span className="text-sm font-medium text-ink">{label}</span>
      <input
        {...props}
        id={id}
        className="min-h-11 w-full rounded-xl border border-line bg-surface px-3 text-base text-ink outline-none placeholder:text-muted focus:border-brand focus:ring-2 focus:ring-brand/30"
      />
      {hint ? <span className="block text-xs text-muted">{hint}</span> : null}
    </label>
  );
}

export function Select({ label, children, ...props }: SelectHTMLAttributes<HTMLSelectElement> & { label: string; children: ReactNode }) {
  const id = props.id ?? props.name ?? label.toLowerCase().replace(/\s+/g, '-');
  return (
    <label className="block space-y-1" htmlFor={id}>
      <span className="text-sm font-medium text-ink">{label}</span>
      <select
        {...props}
        id={id}
        className="min-h-11 w-full rounded-xl border border-line bg-surface px-3 text-base text-ink outline-none placeholder:text-muted focus:border-brand focus:ring-2 focus:ring-brand/30"
      >
        {children}
      </select>
    </label>
  );
}

const BADGE: Record<string, string> = {
  // Each chip keeps its own hue in both themes; the dark variants are translucent so the chip
  // reads as a tint of the surface rather than a bright block.
  PENDING_PAYMENT: 'bg-amber-100 text-amber-900 dark:bg-amber-400/15 dark:text-amber-200',
  PAID: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-400/15 dark:text-emerald-200',
  PROCESSING: 'bg-sky-100 text-sky-900 dark:bg-sky-400/15 dark:text-sky-200',
  SHIPPED: 'bg-indigo-100 text-indigo-900 dark:bg-indigo-400/15 dark:text-indigo-200',
  DELIVERED: 'bg-emerald-200 text-emerald-950 dark:bg-emerald-400/25 dark:text-emerald-100',
  CANCELLED: 'bg-surface-2 text-ink dark:bg-slate-400/15 dark:text-slate-200',
  EXPIRED: 'bg-surface-2 text-ink dark:bg-slate-400/15 dark:text-slate-200',
  CAPTURED: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-400/15 dark:text-emerald-200',
  FAILED: 'bg-danger-soft text-red-900 dark:bg-red-400/15 dark:text-red-200',
  UNKNOWN: 'bg-amber-100 text-amber-900 dark:bg-amber-400/15 dark:text-amber-200',
  ACTIVE: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-400/15 dark:text-emerald-200',
  SUSPENDED: 'bg-danger-soft text-red-900 dark:bg-red-400/15 dark:text-red-200',
};

/** A state as a person reads it: translated when a translation exists, otherwise de-slugged. */
export function stateLabel(value: string): string {
  const key = `state.${value}`;
  return translationKeys().includes(key) ? t(key) : value.replace(/_/g, ' ').toLowerCase();
}

export function Badge({ value }: { value: string }) {
  const key = `state.${value}`;
  const label = translationKeys().includes(key) ? t(key) : value.replace(/_/g, ' ').toLowerCase();
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold ${BADGE[value] ?? 'bg-surface-2 text-ink'}`}>
      {label}
    </span>
  );
}

export function Empty({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="rounded-2xl border border-dashed border-line p-6 text-center">
      <p className="text-sm font-medium text-ink">{title}</p>
      {hint ? <p className="mt-1 text-xs text-muted">{hint}</p> : null}
    </div>
  );
}

export function Loading({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 text-sm text-muted" role="status" aria-live="polite">
      <span className="h-4 w-4 animate-spin rounded-full border-2 border-line border-t-brand" />
      {label}
    </div>
  );
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  // The API answers with a stable code; the interface owns the words. A code with no translation
  // falls back to the server's own message rather than showing a key to a person.
  let message = t('common.somethingWrong');
  if (isApiError(error)) {
    const key = `error.${error.code}`;
    message = translationKeys().includes(key) ? t(key) : error.message;
    if (error.requestId) message = `${message} (${error.requestId.slice(0, 8)})`;
  } else if (error instanceof Error) {
    message = error.message;
  }
  return (
    <div className="rounded-xl bg-danger-soft p-3 text-sm text-danger ring-1 ring-danger/25" role="alert">
      {message}
    </div>
  );
}
