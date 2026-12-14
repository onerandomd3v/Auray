export function formatCustomerMoney(kobo: string): string {
  if (!/^-?(0|[1-9]\d*)$/.test(kobo)) return "Unavailable";
  const amount = BigInt(kobo);
  const absolute = amount < 0n ? -amount : amount;
  const whole = absolute / 100n;
  const fraction = String(absolute % 100n).padStart(2, "0");
  return `${amount < 0n ? "-" : ""}₦${new Intl.NumberFormat("en-NG", { maximumFractionDigits: 0 }).format(whole)}.${fraction}`;
}

export function formatCustomerDate(value: string | null): string {
  if (!value) return "Not available";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Not available";
  return new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" }).format(date);
}

export function purchaseClassification(paidOrderCount: number, returningCustomer: boolean): string {
  if (paidOrderCount < 1) return "No successful purchases";
  if (paidOrderCount === 1) return "One successful purchase";
  return returningCustomer ? "Returning customer" : `${paidOrderCount} successful purchases`;
}

export function customerReadsUnavailable(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "CUSTOMERS_READS_NOT_READY";
}
