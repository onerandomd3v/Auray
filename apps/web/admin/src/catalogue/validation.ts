import type { Category, CategoryInput, ProductInput, VariantInput } from "./types";

export type FieldErrors<T extends string> = Partial<Record<T, string>>;

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function validateCategory(input: CategoryInput): FieldErrors<keyof CategoryInput> {
  const errors: FieldErrors<keyof CategoryInput> = {};
  if (!input.name.trim() || input.name.length > 160) errors.name = "Enter a name up to 160 characters.";
  if (!slugPattern.test(input.slug) || input.slug.length > 160) errors.slug = "Use lowercase letters, numbers and single hyphens.";
  if (input.parentId && !uuidPattern.test(input.parentId)) errors.parentId = "Choose a valid parent category.";
  if (input.sortOrder !== undefined && (!Number.isInteger(input.sortOrder) || input.sortOrder < -2_147_483_648 || input.sortOrder > 2_147_483_647)) {
    errors.sortOrder = "Enter a whole number in the supported range.";
  }
  return errors;
}

export function validateProduct(input: ProductInput, categories?: readonly Category[], existingCategoryId?: string): FieldErrors<keyof ProductInput> {
  const errors: FieldErrors<keyof ProductInput> = {};
  if (!uuidPattern.test(input.categoryId)) errors.categoryId = "Choose a category.";
  else if (categories && !categories.some((category) => {
    if (category.id !== input.categoryId) return false;
    if (category.id === existingCategoryId) return true;
    if (category.parentId === null) return false;
    return categories.some((parent) => parent.id === category.parentId && parent.parentId === null);
  })) {
    errors.categoryId = "Choose a subcategory under a primary category.";
  }
  if (!slugPattern.test(input.slug) || input.slug.length > 180) errors.slug = "Use lowercase letters, numbers and single hyphens.";
  if (!input.name.trim() || input.name.length > 240) errors.name = "Enter a name up to 240 characters.";
  return errors;
}

export function validateVariant(input: VariantInput): FieldErrors<keyof VariantInput> {
  const errors: FieldErrors<keyof VariantInput> = {};
  if (!input.sku.trim() || input.sku.length > 100) errors.sku = "Enter a SKU up to 100 characters.";
  if (!input.size.trim() || input.size.length > 80) errors.size = "Enter a size up to 80 characters.";
  if (!input.color.trim() || input.color.length > 100) errors.color = "Enter a colour name up to 100 characters.";
  if (input.colorCode != null && input.colorCode.length > 16) errors.colorCode = "Use a colour code up to 16 characters.";
  if (!Number.isSafeInteger(input.priceKobo) || input.priceKobo < 0) errors.priceKobo = "Enter a non-negative NGN price with up to two decimal places.";
  return errors;
}

export function toSlug(value: string): string {
  return value.trim().toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}
