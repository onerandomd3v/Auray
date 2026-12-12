export type ProductStatus = "draft" | "published" | "archived";

export interface Category {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  parentId: string | null;
  sortOrder: number;
  isActive: boolean;
}

export interface Subcategory extends Category {
  productCount: number;
}

export interface Product {
  id: string;
  categoryId: string;
  slug: string;
  name: string;
  description: string | null;
  status: ProductStatus;
  publishedAt: string | null;
  archivedAt: string | null;
  thumbnailUrl?: string | null;
}

export interface Variant {
  id: string;
  productId: string;
  sku: string;
  size: string;
  color: string;
  colorCode: string | null;
  /** PostgreSQL bigint is serialized as a decimal string by the API. */
  priceKobo: string;
  isActive: boolean;
  onHand: number;
}

export interface ProductMedia {
  id: string;
  productId: string;
  url: string;
  altText: string;
  position: number;
  storageState?: "uploading" | "ready" | "deleting";
  uploadActive?: boolean;
}

export interface ProductMediaInput {
  altText?: string;
  position?: number;
}

export interface CategoryInput {
  name: string;
  slug: string;
  description?: string | null;
  parentId?: string | null;
  sortOrder?: number;
  isActive?: boolean;
}

export interface ProductInput {
  categoryId: string;
  slug: string;
  name: string;
  description?: string | null;
}

export interface VariantInput {
  sku: string;
  size: string;
  color: string;
  colorCode?: string | null;
  /** Requests use a safe integer count of kobo. */
  priceKobo: number;
}

export interface ProductQuery {
  q?: string;
  categoryId?: string;
  status?: ProductStatus;
  cursor?: string;
  limit?: number;
}

export interface ProductPage {
  data: Product[];
  meta: { nextCursor: string | null };
}
