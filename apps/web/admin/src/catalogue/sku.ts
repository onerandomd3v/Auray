const SKU_LIMIT = 100;

function normalize(value: string): string {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function productIdentity(slug: string): string {
  const normalized = normalize(slug);
  if (normalized.length <= 70) return normalized || "PRODUCT";
  let hash = 2166136261;
  for (const character of slug) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return `${normalized.slice(0, 62)}-${(hash >>> 0).toString(36).toUpperCase().padStart(7, "0")}`;
}

export function suggestVariantSku(productSlug: string, size: string, color: string, existingSkus: readonly string[]): string {
  const base = `${productIdentity(productSlug)}-${normalize(color) || "COLOR"}-${normalize(size) || "SIZE"}`.slice(0, SKU_LIMIT);
  const existing = new Set(existingSkus.map((sku) => sku.toUpperCase()));
  if (!existing.has(base)) return base;

  for (let suffix = 2; ; suffix += 1) {
    const ending = `-${suffix}`;
    const candidate = `${base.slice(0, SKU_LIMIT - ending.length)}${ending}`;
    if (!existing.has(candidate)) return candidate;
  }
}
