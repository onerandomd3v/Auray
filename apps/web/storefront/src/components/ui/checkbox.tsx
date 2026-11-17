import type { ComponentProps, ReactNode } from "react";
import { cx } from "./cx";

type CheckboxProps = Omit<ComponentProps<"input">, "type" | "id"> & {
  id: string;
  label: ReactNode;
  description?: ReactNode;
  error?: string;
};

/**
 * Checkbox with a rich label. Consent must start unchecked: never pass `defaultChecked`
 * or `checked` for policy acceptance or marketing consent.
 */
export function Checkbox({ id, label, description, error, className, ...input }: CheckboxProps) {
  const ids = [description ? `${id}-description` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className={cx("flex gap-3", className)}>
      <span className="relative mt-0.5 flex size-5 shrink-0">
        <input
          id={id}
          type="checkbox"
          aria-invalid={error ? true : undefined}
          aria-describedby={ids}
          className="peer size-5 cursor-pointer appearance-none rounded-control border border-border-strong bg-surface-raised transition-colors checked:border-action checked:bg-action disabled:cursor-not-allowed disabled:border-border disabled:bg-surface-sunken aria-invalid:border-danger"
          {...input}
        />
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          className="pointer-events-none absolute inset-0 m-auto size-3.5 text-action-text opacity-0 peer-checked:opacity-100"
          fill="none"
        >
          <path d="m3.5 8.5 3 3 6-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className="cursor-pointer text-body text-text">
          {label}
        </label>
        {description ? (
          <p id={`${id}-description`} className="text-small text-text-muted">
            {description}
          </p>
        ) : null}
        {error ? (
          <p id={`${id}-error`} className="text-small font-semibold text-danger">
            <span className="sr-only">Error: </span>
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}
