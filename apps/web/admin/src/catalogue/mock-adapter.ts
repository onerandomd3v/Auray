import { CatalogueError } from "./errors";
import { mockCategories, mockProducts, mockVariants } from "./mock-fixtures";
import type { CatalogueAdapter } from "./adapter";
import type { Category, CategoryInput, Product, ProductInput, ProductQuery, ProductStatus, Variant, VariantInput } from "./types";
import { wouldCreateCategoryCycle } from "./category-hierarchy";

let nextId = 10;
const id = () => `90000000-0000-4000-8000-${String(nextId++).padStart(12, "0")}`;
const conflict = (message: string) => new CatalogueError(message, "CONFLICT", 409);

export const mockCatalogueAdapter: CatalogueAdapter = {
  async listCategories() { return [...mockCategories].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)); },
  async createCategory(input: CategoryInput) {
    if (mockCategories.some((item) => item.slug === input.slug)) throw conflict("A category already uses that slug.");
    const category: Category = { id: id(), description: null, parentId: null, sortOrder: 0, isActive: true, ...input };
    mockCategories.push(category);
    return category;
  },
  async updateCategory(categoryId: string, input: Partial<CategoryInput>) {
    const index = mockCategories.findIndex((item) => item.id === categoryId);
    if (index < 0) throw new CatalogueError("Category was not found.", "NOT_FOUND", 404);
    if (input.slug && mockCategories.some((item) => item.id !== categoryId && item.slug === input.slug)) throw conflict("A category already uses that slug.");
    const parentId = input.parentId === undefined ? mockCategories[index].parentId : input.parentId;
    if (wouldCreateCategoryCycle(mockCategories, categoryId, parentId)) throw new CatalogueError("A category cannot be its own parent or a descendant's parent.", "BAD_REQUEST", 400);
    mockCategories[index] = { ...mockCategories[index], ...input };
    return mockCategories[index];
  },
  async listProducts(query: ProductQuery) {
    if (query.q && (query.q.length > 120 || query.q.includes("\0"))) throw new CatalogueError("Search text is not valid.", "BAD_REQUEST", 400);
    if (query.categoryId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(query.categoryId)) throw new CatalogueError("Category filter is not valid.", "BAD_REQUEST", 400);
    if (query.status && !["draft", "published", "archived"].includes(query.status)) throw new CatalogueError("Status filter is not valid.", "BAD_REQUEST", 400);
    if (query.limit !== undefined && (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 100)) throw new CatalogueError("Page size is not valid.", "BAD_REQUEST", 400);
    const q = query.q?.trim().toLocaleLowerCase() ?? "";
    const filtered = mockProducts.filter((item) => (!q || item.name.toLocaleLowerCase().includes(q))
      && (!query.categoryId || item.categoryId === query.categoryId)
      && (!query.status || item.status === query.status));
    const limit = query.limit ?? 24;
    const offset = query.cursor === undefined ? 0 : query.cursor.startsWith("mock:") ? Number(query.cursor.slice(5)) : NaN;
    if (!Number.isSafeInteger(offset) || offset < 0 || (query.cursor && query.cursor.length > 512)) throw new CatalogueError("Page cursor is not valid.", "BAD_REQUEST", 400);
    const page = filtered.slice(offset, offset + limit);
    return { data: page, meta: { nextCursor: offset + limit < filtered.length ? `mock:${offset + limit}` : null } };
  },
  async getProduct(productId: string) {
    const product = mockProducts.find((item) => item.id === productId);
    if (!product) throw new CatalogueError("Product was not found.", "NOT_FOUND", 404);
    return product;
  },
  async createProduct(input: ProductInput) {
    if (mockProducts.some((item) => item.slug === input.slug)) throw conflict("A product already uses that slug.");
    const product: Product = { id: id(), description: null, status: "draft", publishedAt: null, archivedAt: null, ...input };
    mockProducts.unshift(product);
    return product;
  },
  async updateProduct(productId: string, input: Partial<ProductInput>) {
    const product = await this.getProduct(productId);
    if (input.slug && mockProducts.some((item) => item.id !== productId && item.slug === input.slug)) throw conflict("A product already uses that slug.");
    Object.assign(product, input);
    return product;
  },
  async setProductStatus(productId: string, status: ProductStatus) {
    const product = await this.getProduct(productId);
    const allowed = (product.status === "draft" && status === "published")
      || (product.status === "published" && status === "archived")
      || (product.status === "archived" && status === "draft");
    if (product.status !== status && !allowed) throw conflict("That status transition is not available.");
    product.status = status;
    if (status === "published") product.publishedAt ??= new Date().toISOString();
    if (status === "archived") product.archivedAt = new Date().toISOString();
    if (status === "draft") product.archivedAt = null;
    return product;
  },
  async listVariants(productId: string) {
    await this.getProduct(productId);
    return mockVariants.filter((item) => item.productId === productId);
  },
  async createVariant(productId: string, input: VariantInput) {
    await this.getProduct(productId);
    if (mockVariants.some((item) => item.sku === input.sku)) throw conflict("A variant already uses that SKU.");
    const variant: Variant = { id: id(), productId, colorCode: null, isActive: true, onHand: 0, ...input, priceKobo: String(input.priceKobo) };
    mockVariants.push(variant);
    return variant;
  },
  async updateVariant(variantId: string, input: Partial<VariantInput> & { isActive?: boolean }) {
    const variant = mockVariants.find((item) => item.id === variantId);
    if (!variant) throw new CatalogueError("Variant was not found.", "NOT_FOUND", 404);
    if (input.sku && mockVariants.some((item) => item.id !== variantId && item.sku === input.sku)) throw conflict("A variant already uses that SKU.");
    const { priceKobo, ...rest } = input;
    Object.assign(variant, rest);
    if (priceKobo !== undefined) variant.priceKobo = String(priceKobo);
    return variant;
  },
};
