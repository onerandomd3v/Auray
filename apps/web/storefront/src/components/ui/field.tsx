import type { ComponentProps, ReactNode } from "react";
import { cx } from "./cx";

// 16px text prevents iOS zoom on focus. Focus thickens the border to 2px with an inset ring.
const control =
  "w-full border border-border-strong bg-surface-raised px-4 text-body-lg text-text placeholder:text-text-subtle transition-[border-color,box-shadow] duration-300 ease-soft hover:border-text focus-visible:border-text focus-visible:shadow-[inset_0_0_0_1px_var(--color-text)] focus-visible:outline-none disabled:cursor-not-allowed disabled:border-border disabled:bg-surface-sunken disabled:text-text-subtle aria-invalid:border-danger aria-invalid:shadow-[inset_0_0_0_1px_var(--color-danger)]";

type FieldMeta = { id: string; label: string; hint?: string; error?: string; required?: boolean; optional?: boolean };

export function describedBy({ id, hint, error }: Pick<FieldMeta, "id" | "hint" | "error">): string | undefined {
  const ids = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean);
  return ids.length ? ids.join(" ") : undefined;
}

/** Label, hint and error around a form control. Hint and error are linked through aria-describedby. */
export function FieldShell({
  id,
  label,
  hint,
  error,
  required,
  optional,
  children,
  className,
}: FieldMeta & { children: ReactNode; className?: string }) {
  return (
    <div className={cx("flex flex-col gap-2", className)}>
      <label htmlFor={id} className="text-caption text-text">
        {label}
        {required ? (
          <span aria-hidden="true" className="text-text-muted">
            {" *"}
          </span>
        ) : null}
        {optional ? <span className="text-text-muted"> (optional)</span> : null}
      </label>
      {children}
      {hint ? (
        <p id={`${id}-hint`} className="text-caption text-text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="text-caption text-danger">
          <span className="sr-only">Error: </span>
          {error}
        </p>
      ) : null}
    </div>
  );
}

type TextFieldProps = FieldMeta & Omit<ComponentProps<"input">, "id" | "ref"> & { inputRef?: ComponentProps<"input">["ref"] };

export function TextField({ id, label, hint, error, required, optional, className, inputRef, ...input }: TextFieldProps) {
  const meta = { id, label, hint, error, required, optional };
  return (
    <FieldShell {...meta} className={className}>
      <input
        id={id}
        ref={inputRef}
        required={required}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(meta)}
        className={cx(control, "h-12")}
        {...input}
      />
    </FieldShell>
  );
}

type TextareaFieldProps = FieldMeta & Omit<ComponentProps<"textarea">, "id">;

export function TextareaField({ id, label, hint, error, required, optional, className, rows = 4, ...textarea }: TextareaFieldProps) {
  const meta = { id, label, hint, error, required, optional };
  return (
    <FieldShell {...meta} className={className}>
      <textarea
        id={id}
        rows={rows}
        required={required}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(meta)}
        className={cx(control, "py-3")}
        {...textarea}
      />
    </FieldShell>
  );
}

type SelectFieldProps = FieldMeta & Omit<ComponentProps<"select">, "id">;

export function SelectField({ id, label, hint, error, required, optional, className, children, ...select }: SelectFieldProps) {
  const meta = { id, label, hint, error, required, optional };
  return (
    <FieldShell {...meta} className={className}>
      <div className="relative">
        <select
          id={id}
          required={required}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(meta)}
          className={cx(control, "h-12 appearance-none pr-10")}
          {...select}
        >
          {children}
        </select>
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          className="pointer-events-none absolute right-4 top-1/2 size-3 -translate-y-1/2 text-text"
          fill="none"
        >
          <path d="m3 6 5 5 5-5" stroke="currentColor" strokeWidth="1" />
        </svg>
      </div>
    </FieldShell>
  );
}
