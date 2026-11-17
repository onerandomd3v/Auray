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
    <div className={cx("flex gap-4", className)}>
      <span className="relative mt-[3px] flex size-[18px] shrink-0">
        <input
          id={id}
          type="checkbox"
          aria-invalid={error ? true : undefined}
          aria-describedby={ids}
          className="peer size-[18px] cursor-pointer appearance-none border border-border-strong bg-surface-raised transition-colors duration-300 ease-soft checked:border-action checked:bg-action hover:border-text disabled:cursor-not-allowed disabled:border-border disabled:bg-surface-sunken aria-invalid:border-danger"
          {...input}
        />
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          className="pointer-events-none absolute inset-0 m-auto size-3 text-action-text opacity-0 transition-opacity duration-300 peer-checked:opacity-100"
          fill="none"
        >
          <path d="m3.5 8.5 3 3 6-7" stroke="currentColor" strokeWidth="1.4" />
        </svg>
      </span>
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className="cursor-pointer text-body text-text">
          {label}
        </label>
        {description ? (
          <p id={`${id}-description`} className="text-caption text-text-muted">
            {description}
          </p>
        ) : null}
        {error ? (
          <p id={`${id}-error`} className="text-caption text-danger">
            <span className="sr-only">Error: </span>
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}
