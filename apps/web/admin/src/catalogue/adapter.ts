import { CatalogueError } from "./errors";
import type { Category, CategoryInput, Product, ProductInput, ProductMedia, ProductMediaInput, ProductPage, ProductQuery, ProductStatus, Variant, VariantInput } from "./types";

export interface CatalogueAdapter {
  listCategories(): Promise<Category[]>;
  createCategory(input: CategoryInput): Promise<Category>;
  updateCategory(id: string, input: Partial<CategoryInput>): Promise<Category>;
  listProducts(query: ProductQuery): Promise<ProductPage>;
  getProduct(id: string): Promise<Product>;
  createProduct(input: ProductInput): Promise<Product>;
  updateProduct(id: string, input: Partial<ProductInput>): Promise<Product>;
  setProductStatus(id: string, status: ProductStatus): Promise<Product>;
  listVariants(productId: string): Promise<Variant[]>;
  createVariant(productId: string, input: VariantInput): Promise<Variant>;
  updateVariant(id: string, input: Partial<VariantInput> & { isActive?: boolean; onHand?: number }): Promise<Variant>;
  listProductMedia(productId: string): Promise<ProductMedia[]>;
  uploadProductMedia(productId: string, file: File, altText: string): Promise<ProductMedia>;
  updateProductMedia(id: string, input: ProductMediaInput): Promise<ProductMedia>;
  deleteProductMedia(id: string): Promise<void>;
}

export const unavailableCatalogueAdapter: CatalogueAdapter = {
  async listCategories() { return unavailable(); },
  async createCategory() { return unavailable(); },
  async updateCategory() { return unavailable(); },
  async listProducts() { return unavailable(); },
  async getProduct() { return unavailable(); },
  async createProduct() { return unavailable(); },
  async updateProduct() { return unavailable(); },
  async setProductStatus() { return unavailable(); },
  async listVariants() { return unavailable(); },
  async createVariant() { return unavailable(); },
  async updateVariant() { return unavailable(); },
  async listProductMedia() { return unavailable(); },
  async uploadProductMedia() { return unavailable(); },
  async updateProductMedia() { return unavailable(); },
  async deleteProductMedia() { return unavailable(); },
};

function unavailable<T>(): Promise<T> {
  return Promise.reject(new CatalogueError(
    "The owner API is not connected in this build.",
    "ADMIN_INTEGRATION_UNAVAILABLE",
    503,
  ));
}

let developmentAdapter: Promise<CatalogueAdapter> | undefined;

/** The authenticated same-origin BFF is the default; fixtures require explicit development opt-in. */
export async function getCatalogueAdapter(): Promise<CatalogueAdapter> {
  if (process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_ADMIN_DATA_MODE === "mock" && process.env.NEXT_PUBLIC_ADMIN_E2E !== "1") return loadMockCatalogueAdapter();
  if (typeof window === "undefined") return unavailableCatalogueAdapter;
  const module = await import("./api-adapter");
  return module.apiCatalogueAdapter;
}

function loadMockCatalogueAdapter(): Promise<CatalogueAdapter> {
  developmentAdapter ??= import("./mock-adapter").then((module) => module.mockCatalogueAdapter).catch((error: unknown) => {
    developmentAdapter = undefined;
    throw error;
  });
  return developmentAdapter;
}

export async function resolveCatalogueAdapter(load: () => Promise<CatalogueAdapter> = getCatalogueAdapter): Promise<{ adapter: CatalogueAdapter | null; error: unknown | null }> {
  try {
    return { adapter: await load(), error: null };
  } catch (error) {
    return { adapter: null, error: error ?? new Error("The catalogue adapter could not be loaded.") };
  }
}
