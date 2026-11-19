/**
 * The guest bag, as stored in the browser. It holds only what identifies a line: the variant, its product
 * (so the server can look up the name, image and stock) and a quantity. Prices are never stored or trusted
 * here; the cart page asks the API to price every line each time it is shown.
 */
export const BAG_STORAGE_KEY = "auray.bag.v1";
/** The contract allows 50 lines and 99 per line; a smaller per-line cap suits a clothing bag. */
export const MAX_BAG_LINES = 50;
export const MAX_LINE_QUANTITY = 10;

export type BagLine = { variantId: string; productSlug: string; quantity: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9-]{1,160}$/;

const clampQuantity = (n: number) => Math.min(Math.max(Math.trunc(n), 1), MAX_LINE_QUANTITY);

/**
 * Turns anything (stored JSON, a server action argument) into a valid bag: drops malformed lines,
 * clamps quantities, merges duplicate variants and caps the number of lines. Never throws.
 */
export function sanitizeBag(value: unknown): BagLine[] {
  if (!Array.isArray(value)) return [];
  const merged = new Map<string, BagLine>();
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const { variantId, productSlug, quantity } = raw as Record<string, unknown>;
    if (typeof variantId !== "string" || !UUID.test(variantId)) continue;
    if (typeof productSlug !== "string" || !SLUG.test(productSlug)) continue;
    if (typeof quantity !== "number" || !Number.isFinite(quantity) || quantity < 1) continue;
    const key = variantId.toLowerCase();
    const existing = merged.get(key);
    if (existing) existing.quantity = clampQuantity(existing.quantity + quantity);
    else if (merged.size < MAX_BAG_LINES) merged.set(key, { variantId: key, productSlug, quantity: clampQuantity(quantity) });
  }
  return [...merged.values()];
}

/** Adds a variant, or raises its quantity if it is already in the bag. */
export function addToBag(lines: BagLine[], line: { variantId: string; productSlug: string }, quantity = 1): BagLine[] {
  return sanitizeBag([...lines, { ...line, quantity }]);
}

export function setLineQuantity(lines: BagLine[], variantId: string, quantity: number): BagLine[] {
  return sanitizeBag(lines.map((l) => (l.variantId === variantId.toLowerCase() ? { ...l, quantity } : l)));
}

export function removeLines(lines: BagLine[], variantIds: string[]): BagLine[] {
  const drop = new Set(variantIds.map((id) => id.toLowerCase()));
  return lines.filter((l) => !drop.has(l.variantId));
}

export function bagCount(lines: BagLine[]): number {
  return lines.reduce((sum, l) => sum + l.quantity, 0);
}
