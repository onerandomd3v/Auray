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
 * Size / colour selector on native radios (arrow keys move between options).
 * Sizes render as quiet text that underlines when selected; colours as swatches with a ring.
 * Unavailable options stay visible, struck through and announced as sold out.
 */
export function OptionGroup({ name, legend, options, defaultValue, required, disabledLabel = "sold out", className }: OptionGroupProps) {
  const swatches = options.some((o) => o.swatch);
  return (
    <fieldset className={cx("flex flex-col", className)}>
      <legend className="mb-4 text-caption text-text-muted">{legend}</legend>
      <div className={cx("flex flex-wrap", swatches ? "gap-4" : "gap-x-2 gap-y-1")}>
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
              {swatches ? (
                <label
                  htmlFor={id}
                  className="flex cursor-pointer flex-col items-center gap-2 text-caption text-text-muted peer-checked:text-text peer-focus-visible:outline peer-focus-visible:outline-1 peer-focus-visible:outline-offset-4 peer-focus-visible:outline-focus peer-disabled:cursor-not-allowed peer-disabled:text-text-subtle peer-disabled:line-through peer-checked:[&>span:first-child]:ring-text"
                >
                  <span
                    aria-hidden="true"
                    className="size-7 rounded-full border border-black/10 ring-1 ring-transparent ring-offset-2 ring-offset-surface transition-shadow duration-300"
                    style={{ backgroundColor: option.swatch }}
                  />
                  {option.label}
                  {option.disabled ? <span className="sr-only">, {disabledLabel}</span> : null}
                </label>
              ) : (
                <label
                  htmlFor={id}
                  className="flex h-11 min-w-11 cursor-pointer items-center justify-center px-2 text-small text-text-muted transition-colors duration-300 hover:text-text peer-checked:text-text peer-checked:underline peer-checked:decoration-1 peer-checked:underline-offset-[6px] peer-focus-visible:outline peer-focus-visible:outline-1 peer-focus-visible:outline-focus peer-disabled:cursor-not-allowed peer-disabled:text-text-subtle peer-disabled:line-through"
                >
                  {option.label}
                  {option.disabled ? <span className="sr-only">, {disabledLabel}</span> : null}
                </label>
              )}
            </span>
          );
        })}
      </div>
    </fieldset>
  );
}
