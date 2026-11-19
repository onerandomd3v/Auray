import { Search } from "lucide-react";
import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";

type Common = { id: string; label: string; hint?: string; error?: string; required?: boolean; children?: ReactNode };

function FieldFrame({ id, label, hint, error, required, children }: Common) {
  return <div className="grid min-w-0 content-start gap-1">
    <label className="text-caption text-text" htmlFor={id}>{label}{required && <span aria-hidden="true"> *</span>}</label>
    {children}
    {hint && <p className="mt-px text-caption text-text-muted" id={`${id}-hint`}>{hint}</p>}
    {error && <p className="mt-px text-caption text-danger" id={`${id}-error`} aria-live="polite" aria-atomic="true">{error}</p>}
  </div>;
}

function describedBy(id: string, hint?: string, error?: string) {
  return [hint ? `${id}-hint` : "", error ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;
}

const control = "min-h-12 w-full border border-border-strong bg-surface-raised px-3 py-2 text-body-lg text-text placeholder:text-text-subtle hover:border-text focus-visible:border-text focus-visible:shadow-[inset_0_0_0_1px_var(--color-text)] focus-visible:outline-none aria-[invalid=true]:border-danger aria-[invalid=true]:shadow-[inset_0_0_0_1px_var(--color-danger)] disabled:cursor-not-allowed disabled:bg-surface-sunken disabled:text-text-subtle";

export function Input({ id, label, hint, error, required, className = "", ...props }: Common & InputHTMLAttributes<HTMLInputElement>) {
  return <FieldFrame id={id} label={label} hint={hint} error={error} required={required}>
    <input className={`${control} ${className}`} id={id} aria-invalid={Boolean(error)} aria-describedby={describedBy(id, hint, error)} required={required} {...props} />
  </FieldFrame>;
}

export function SearchInput({ id, label, hint, error, required, className = "", ...props }: Common & InputHTMLAttributes<HTMLInputElement>) {
  return <FieldFrame id={id} label={label} hint={hint} error={error} required={required}>
    <div className="relative">
      <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" size={16} />
      <input className={`${control} pl-10 ${className}`} id={id} type="search" aria-invalid={Boolean(error)} aria-describedby={describedBy(id, hint, error)} required={required} {...props} />
    </div>
  </FieldFrame>;
}

export function Textarea({ id, label, hint, error, required, className = "", ...props }: Common & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <FieldFrame id={id} label={label} hint={hint} error={error} required={required}>
    <textarea className={`${control} min-h-28 resize-y ${className}`} id={id} aria-invalid={Boolean(error)} aria-describedby={describedBy(id, hint, error)} required={required} {...props} />
  </FieldFrame>;
}

export function Select({ id, label, hint, error, required, children, className = "", ...props }: Common & SelectHTMLAttributes<HTMLSelectElement>) {
  return <FieldFrame id={id} label={label} hint={hint} error={error} required={required}>
    <select className={`${control} ${className}`} id={id} aria-invalid={Boolean(error)} aria-describedby={describedBy(id, hint, error)} required={required} {...props}>{children}</select>
  </FieldFrame>;
}

// Keep the existing form call sites readable while exposing the shared primitives by role.
export const TextField = Input;
export const TextareaField = Textarea;
export const SelectField = Select;
