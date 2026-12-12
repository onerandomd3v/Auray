import type { Category, Product, Variant } from "../../../src/catalogue/types";

export const mockCategories: Category[] = [
  { id: "10000000-0000-4000-8000-000000000001", name: "Sample clothing", slug: "sample-clothing", description: "Development fixture category.", parentId: null, sortOrder: 0, isActive: true },
  { id: "10000000-0000-4000-8000-000000000002", name: "Sample accessories", slug: "sample-accessories", description: null, parentId: null, sortOrder: 1, isActive: true },
  { id: "10000000-0000-4000-8000-000000000003", name: "Linen", slug: "linen", description: null, parentId: "10000000-0000-4000-8000-000000000001", sortOrder: 0, isActive: true },
  { id: "10000000-0000-4000-8000-000000000004", name: "Scarves", slug: "scarves", description: null, parentId: "10000000-0000-4000-8000-000000000002", sortOrder: 0, isActive: true },
];

export const mockProducts: Product[] = [
  { id: "20000000-0000-4000-8000-000000000001", categoryId: mockCategories[2].id, slug: "sample-linen-set", name: "Sample Linen Set", description: "Fixture data shown only in development.", status: "draft", publishedAt: null, archivedAt: null },
  { id: "20000000-0000-4000-8000-000000000002", categoryId: mockCategories[2].id, slug: "sample-wrap-dress", name: "Sample Wrap Dress", description: "Fixture data shown only in development.", status: "published", publishedAt: "2026-01-01T00:00:00.000Z", archivedAt: null },
  { id: "20000000-0000-4000-8000-000000000003", categoryId: mockCategories[3].id, slug: "sample-scarf", name: "Sample Scarf", description: null, status: "archived", publishedAt: "2025-10-01T00:00:00.000Z", archivedAt: "2026-02-01T00:00:00.000Z" },
];

export const mockVariants: Variant[] = [
  { id: "30000000-0000-4000-8000-000000000001", productId: mockProducts[0].id, sku: "SAMPLE-LINEN-S", size: "S", color: "Olive", colorCode: null, priceKobo: "1250000", isActive: true, onHand: 0 },
  { id: "30000000-0000-4000-8000-000000000002", productId: mockProducts[0].id, sku: "SAMPLE-LINEN-M", size: "M", color: "Olive", colorCode: null, priceKobo: "1250000", isActive: true, onHand: 0 },
  { id: "30000000-0000-4000-8000-000000000003", productId: mockProducts[1].id, sku: "SAMPLE-WRAP-01", size: "One size", color: "Wine", colorCode: null, priceKobo: "875050", isActive: true, onHand: 0 },
];
