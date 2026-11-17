"use client";

import { useState } from "react";
import { cx } from "./cx";

type QuantityStepperProps = {
  name?: string;
  label?: string;
  defaultValue?: number;
  min?: number;
  max?: number;
  onChange?: (value: number) => void;
  className?: string;
};

/** Quantity control. The server still validates quantity and availability at checkout. */
export function QuantityStepper({
  name = "quantity",
  label = "Quantity",
  defaultValue = 1,
  min = 1,
  max = 10,
  onChange,
  className,
}: QuantityStepperProps) {
  const [value, setValue] = useState(Math.min(Math.max(defaultValue, min), max));
  const update = (next: number) => {
    const clamped = Math.min(Math.max(next, min), max);
    setValue(clamped);
    onChange?.(clamped);
  };
  const button =
    "flex size-11 items-center justify-center text-text transition-colors hover:bg-surface-sunken disabled:cursor-not-allowed disabled:text-text-subtle disabled:hover:bg-transparent";
  return (
    <div
      role="group"
      aria-label={label}
      className={cx("inline-flex items-center rounded-control border border-border-strong bg-surface-raised", className)}
    >
      <button type="button" className={button} onClick={() => update(value - 1)} disabled={value <= min} aria-label={`Decrease ${label.toLowerCase()}`}>
        <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5" fill="none">
          <path d="M3 8h10" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </button>
      <output aria-live="polite" className="w-10 text-center text-body tabular-nums text-text">
        {value}
      </output>
      <button type="button" className={button} onClick={() => update(value + 1)} disabled={value >= max} aria-label={`Increase ${label.toLowerCase()}`}>
        <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5" fill="none">
          <path d="M3 8h10M8 3v10" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </button>
      <input type="hidden" name={name} value={value} />
    </div>
  );
}
