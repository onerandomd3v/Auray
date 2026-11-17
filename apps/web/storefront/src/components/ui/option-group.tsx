import { cx } from "./cx";

export type Option = { value: string; label: string; disabled?: boolean; swatch?: string };

type OptionGroupProps = {
  name: string;
  legend: string;
  options: Option[];
  defaultValue?: string;
  required?: boolean;
  disabledLabel?: string;
  className?: string;
};

/**
 * Size / colour selector built on native radios (arrow keys move between options).
 * Unavailable options stay visible, are struck through and are announced as sold out.
 */
export function OptionGroup({ name, legend, options, defaultValue, required, disabledLabel = "sold out", className }: OptionGroupProps) {
  return (
    <fieldset className={cx("flex flex-col", className)}>
      <legend className="mb-3 text-label font-semibold uppercase text-text">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => {
          const id = `${name}-${option.value}`.replace(/[^a-zA-Z0-9_-]/g, "-");
          return (
            <span key={option.value} className="relative">
              <input
                id={id}
                type="radio"
                name={name}
                value={option.value}
                defaultChecked={option.value === defaultValue}
                disabled={option.disabled}
                required={required}
                className="peer sr-only"
              />
              <label
                htmlFor={id}
                className="flex h-11 min-w-11 cursor-pointer items-center justify-center gap-2 rounded-control border border-border-strong bg-surface-raised px-4 text-small text-text transition-colors hover:border-text peer-checked:border-action peer-checked:bg-action peer-checked:text-action-text peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus peer-disabled:cursor-not-allowed peer-disabled:border-border peer-disabled:bg-surface-sunken peer-disabled:text-text-subtle peer-disabled:line-through"
              >
                {option.swatch ? (
                  <span
                    aria-hidden="true"
                    className="size-4 rounded-full border border-current"
                    style={{ backgroundColor: option.swatch }}
                  />
                ) : null}
                {option.label}
                {option.disabled ? <span className="sr-only">, {disabledLabel}</span> : null}
              </label>
            </span>
          );
        })}
      </div>
    </fieldset>
  );
}
