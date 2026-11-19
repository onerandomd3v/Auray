const decimalPattern = /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/;

export function ngnToKobo(value: string): number | null {
  const clean = value.trim();
  if (!decimalPattern.test(clean)) return null;
  const [whole, fraction = ""] = clean.split(".");
  try {
    const kobo = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
    return kobo <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(kobo) : null;
  } catch {
    return null;
  }
}

export function koboToNgn(value: string | number): string {
  if (!/^(?:0|[1-9]\d*)$/.test(String(value))) return "—";
  const kobo = BigInt(value);
  const naira = new Intl.NumberFormat("en-NG", { maximumFractionDigits: 0 }).format(Number(kobo / 100n));
  const fraction = Number(kobo % 100n);
  return `₦${naira}${fraction ? `.${String(fraction).padStart(2, "0")}` : ""}`;
}

export function koboToNgnInput(value: string): string {
  if (!/^(?:0|[1-9]\d*)$/.test(value)) return "";
  const kobo = BigInt(value);
  const whole = String(kobo / 100n);
  const fraction = Number(kobo % 100n);
  return fraction ? `${whole}.${String(fraction).padStart(2, "0")}` : whole;
}
