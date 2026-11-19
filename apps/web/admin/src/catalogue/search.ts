export const productSearchLimit = 120;

export function normalizeProductSearch(value: string): string {
  return value.trim().slice(0, productSearchLimit);
}
