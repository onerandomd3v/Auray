import { cx } from "./cx";

/**
 * Formats integer NGN kobo for display, e.g. 2500000 → "₦25,000" and 2500050 → "₦25,000.50".
 * Display only: totals always come from the API, never from client arithmetic.
 */
export function formatNaira(amountKobo: number): string {
  if (!Number.isSafeInteger(amountKobo)) throw new TypeError("amountKobo must be a safe integer");
  const sign = amountKobo < 0 ? "-" : "";
  const abs = Math.abs(amountKobo);
  const naira = Math.trunc(abs / 100).toLocaleString("en-NG");
  const kobo = abs % 100;
  return `${sign}₦${naira}${kobo ? `.${String(kobo).padStart(2, "0")}` : ""}`;
}

type PriceProps = { amountKobo: number; prefix?: string; className?: string };

export function Price({ amountKobo, prefix, className }: PriceProps) {
  return (
    <data value={amountKobo} className={cx("tabular-nums", className)}>
      {prefix ? `${prefix} ` : null}
      {formatNaira(amountKobo)}
    </data>
  );
}
