"use client";

import { useState } from "react";
import { cx } from "./cx";

type QuantityStepperProps = {
  name?: string;
  label?: string;
  defaultValue?: number;
  /** Controlled value. When set, the parent owns the number and `onChange` must update it. */
  value?: number;
  disabled?: boolean;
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
  value: controlled,
  disabled = false,
  min = 1,
  max = 10,
  onChange,
  className,
}: QuantityStepperProps) {
  const [internal, setInternal] = useState(Math.min(Math.max(defaultValue, min), max));
  const value = controlled ?? internal;
  const update = (next: number) => {
    const clamped = Math.min(Math.max(next, min), max);
    if (controlled === undefined) setInternal(clamped);
    onChange?.(clamped);
  };
  const button =
    "flex size-11 items-center justify-center text-text transition-opacity duration-300 hover:opacity-60 disabled:cursor-not-allowed disabled:text-text-subtle disabled:hover:opacity-100";
  return (
    <div role="group" aria-label={label} className={cx("inline-flex items-center rounded-pill border border-border", className)}>
      <button type="button" className={button} onClick={() => update(value - 1)} disabled={disabled || value <= min} aria-label={`Decrease ${label.toLowerCase()}`}>
        <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3" fill="none">
          <path d="M3 8h10" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>
      <output aria-live="polite" className="w-8 text-center text-small tabular-nums text-text">
        {value}
      </output>
      <button type="button" className={button} onClick={() => update(value + 1)} disabled={disabled || value >= max} aria-label={`Increase ${label.toLowerCase()}`}>
        <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3" fill="none">
          <path d="M3 8h10M8 3v10" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>
      <input type="hidden" name={name} value={value} />
    </div>
  );
}
