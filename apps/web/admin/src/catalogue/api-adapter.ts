import { AdminHttpError, adminFetch as fetchAdmin, apiData } from "../client/admin-fetch";
import { CatalogueError } from "./errors";
import type { CatalogueAdapter } from "./adapter";
import type { Category, CategoryInput, Product, ProductInput, ProductMedia, ProductMediaInput, ProductPage, ProductQuery, ProductStatus, Subcategory, Variant, VariantInput } from "./types";

async function adminFetch<T>(path: string, init?: RequestInit): Promise<T> {
  try { return await fetchAdmin<T>(path, init); }
  catch (error) {
    if (error instanceof AdminHttpError) throw new CatalogueError(error.message, error.code, error.status);
    throw error;
  }
}

export const apiCatalogueAdapter: CatalogueAdapter = {
  async listCategories() { return apiData<Category[]>(await adminFetch("/api/admin/catalog/categories")); },
  async listSubcategories(primaryCategoryId: string) { return apiData<Subcategory[]>(await adminFetch(`/api/admin/catalog/categories/${encodeURIComponent(primaryCategoryId)}/subcategories`)); },
  async createCategory(input: CategoryInput) { return apiData<Category>(await adminFetch("/api/admin/catalog/categories", { method: "POST", body: JSON.stringify(input) })); },
  async updateCategory(id: string, input: Partial<CategoryInput>) { return apiData<Category>(await adminFetch(`/api/admin/catalog/categories/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(input) })); },
  async deleteCategory(id: string) { await adminFetch(`/api/admin/catalog/categories/${encodeURIComponent(id)}`, { method: "DELETE" }); },
  async listProducts(query: ProductQuery) {
    const params = new URLSearchParams();
    if (query.limit !== undefined) params.set("limit", String(query.limit));
    if (query.cursor !== undefined) params.set("cursor", query.cursor);
    if (query.q !== undefined) params.set("q", query.q);
    if (query.categoryId !== undefined) params.set("categoryId", query.categoryId);
    if (query.status !== undefined) params.set("status", query.status);
    const suffix = params.size ? `?${params.toString()}` : "";
    return adminFetch<ProductPage>(`/api/admin/catalog/products${suffix}`);
  },
  async getProduct(id: string) { return apiData<Product>(await adminFetch(`/api/admin/catalog/products/${encodeURIComponent(id)}`)); },
  async createProduct(input: ProductInput) { return apiData<Product>(await adminFetch("/api/admin/catalog/products", { method: "POST", body: JSON.stringify(input) })); },
  async updateProduct(id: string, input: Partial<ProductInput>) { return apiData<Product>(await adminFetch(`/api/admin/catalog/products/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(input) })); },
  async setProductStatus(id: string, status: ProductStatus) { return apiData<Product>(await adminFetch(`/api/admin/catalog/products/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ status }) })); },
  async deleteProduct(id: string) { await adminFetch(`/api/admin/catalog/products/${encodeURIComponent(id)}`, { method: "DELETE" }); },
  async listVariants(productId: string) { return apiData<Variant[]>(await adminFetch(`/api/admin/catalog/products/${encodeURIComponent(productId)}/variants`)); },
  async createVariant(productId: string, input: VariantInput) { return apiData<Variant>(await adminFetch(`/api/admin/catalog/products/${encodeURIComponent(productId)}/variants`, { method: "POST", body: JSON.stringify(input) })); },
  async updateVariant(id: string, input: Partial<VariantInput> & { isActive?: boolean; onHand?: number }) { return apiData<Variant>(await adminFetch(`/api/admin/catalog/variants/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(input) })); },
  async listProductMedia(productId: string) { return apiData<ProductMedia[]>(await adminFetch(`/api/admin/catalog/products/${encodeURIComponent(productId)}/media`)); },
  async uploadProductMedia(productId: string, file: File, altText: string) { const body = new FormData(); body.set("file", file, file.name); body.set("altText", altText); return apiData<ProductMedia>(await adminFetch(`/api/admin/catalog/products/${encodeURIComponent(productId)}/media`, { method: "POST", body })); },
  async updateProductMedia(id: string, input: ProductMediaInput) { return apiData<ProductMedia>(await adminFetch(`/api/admin/catalog/media/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(input) })); },
  async deleteProductMedia(id: string) { await adminFetch(`/api/admin/catalog/media/${encodeURIComponent(id)}`, { method: "DELETE" }); },
};
