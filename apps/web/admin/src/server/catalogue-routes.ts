import { adminError, adminJson, callAdminApi, isAdminApiResult, readJsonObject, refreshAdminSessionCookies, type AdminBffDependencies } from "./admin-bff";

type RouteContext = Readonly<{ params: Promise<Readonly<Record<string, string>>> }>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const categoryKeys = ["name", "slug", "description", "parentId", "sortOrder", "isActive"] as const;
const productKeys = ["categoryId", "slug", "name", "description"] as const;
const variantKeys = ["sku", "size", "color", "colorCode", "priceKobo", "isActive", "onHand"] as const;

function hasOnly(body: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(body).every((key) => keys.includes(key));
}

function validCategory(body: Record<string, unknown>, partial = false): boolean {
  return hasOnly(body, categoryKeys) && (partial || typeof body.name === "string" && typeof body.slug === "string");
}

function validProduct(body: Record<string, unknown>, partial = false): boolean {
  return hasOnly(body, productKeys) && (partial || typeof body.categoryId === "string" && typeof body.slug === "string" && typeof body.name === "string");
}

function validVariant(body: Record<string, unknown>, partial = false): boolean {
  return hasOnly(body, variantKeys) && (partial || typeof body.sku === "string" && typeof body.size === "string" && typeof body.color === "string" && typeof body.priceKobo === "number");
}

async function returnApi(request: Request, result: Awaited<ReturnType<typeof callAdminApi>>): Promise<Response> {
  if (!isAdminApiResult(result)) return result;
  return refreshAdminSessionCookies(adminJson(result.payload, result.status), request, result.status);
}

function encodeQuery(request: Request): string | Response {
  const input = new URL(request.url);
  const allowed = new Set(["limit", "cursor", "q", "categoryId", "status"]);
  const params = new URLSearchParams();
  for (const [key, value] of input.searchParams) {
    if (!allowed.has(key) || input.searchParams.getAll(key).length !== 1) return adminError(400, "CATALOGUE_QUERY_INVALID", "Review the catalogue filters and try again.");
    if (key === "limit" && (!/^\d{1,3}$/.test(value) || Number(value) < 1 || Number(value) > 100)) return adminError(400, "CATALOGUE_QUERY_INVALID", "Review the catalogue filters and try again.");
    if (key === "q" && (value.length > 120 || value.includes("\0"))) return adminError(400, "CATALOGUE_QUERY_INVALID", "Review the catalogue filters and try again.");
    if (key === "categoryId" && !uuid.test(value)) return adminError(400, "CATALOGUE_QUERY_INVALID", "Review the catalogue filters and try again.");
    if (key === "status" && !["draft", "published", "archived"].includes(value)) return adminError(400, "CATALOGUE_QUERY_INVALID", "Review the catalogue filters and try again.");
    if (key === "cursor" && (value.length > 16_384 || !/^[A-Za-z0-9_-]+$/.test(value))) return adminError(400, "CATALOGUE_QUERY_INVALID", "Review the catalogue filters and try again.");
    params.append(key, value);
  }
  const query = params.toString();
  return query ? `?${query}` : "";
}

export async function listCategoriesRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  return returnApi(request, await callAdminApi(request, "/v1/admin/catalog/categories", "GET", "session", undefined, dependencies));
}

export async function createCategoryRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  if (!validCategory(body) || (body.parentId !== undefined && body.parentId !== null && (typeof body.parentId !== "string" || !uuid.test(body.parentId)))) return adminError(400, "CATEGORY_INPUT_INVALID", "Review the category details and try again.");
  return returnApi(request, await callAdminApi(request, "/v1/admin/catalog/categories", "POST", "session", body, dependencies));
}

export async function updateCategoryRoute(request: Request, context: RouteContext, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const { id } = await context.params;
  if (!uuid.test(id ?? "")) return adminError(404, "CATEGORY_NOT_FOUND", "The requested category could not be found.");
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  if (Object.keys(body).length === 0 || !validCategory(body, true) || (body.parentId !== undefined && body.parentId !== null && (typeof body.parentId !== "string" || !uuid.test(body.parentId)))) return adminError(400, "CATEGORY_INPUT_INVALID", "Review the category details and try again.");
  return returnApi(request, await callAdminApi(request, `/v1/admin/catalog/categories/${id}`, "PUT", "session", body, dependencies));
}

export async function deleteCategoryRoute(request: Request, context: RouteContext, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const { id } = await context.params;
  if (!uuid.test(id ?? "")) return adminError(404, "CATEGORY_NOT_FOUND", "The requested category could not be found.");
  return returnApi(request, await callAdminApi(request, `/v1/admin/catalog/categories/${id}`, "DELETE", "session", undefined, dependencies));
}

export async function listSubcategoriesRoute(request: Request, context: RouteContext, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const { id } = await context.params;
  if (!uuid.test(id ?? "")) return adminError(404, "CATEGORY_NOT_FOUND", "The requested category could not be found.");
  return returnApi(request, await callAdminApi(request, `/v1/admin/catalog/categories/${id}/subcategories`, "GET", "session", undefined, dependencies));
}

export async function listProductsRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const query = encodeQuery(request);
  if (query instanceof Response) return query;
  return returnApi(request, await callAdminApi(request, `/v1/admin/catalog/products${query}`, "GET", "session", undefined, dependencies));
}

export async function createProductRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  if (!validProduct(body) || !uuid.test(String(body.categoryId))) return adminError(400, "PRODUCT_INPUT_INVALID", "Review the product details and try again.");
  return returnApi(request, await callAdminApi(request, "/v1/admin/catalog/products", "POST", "session", body, dependencies));
}

export async function productByIdRoute(request: Request, context: RouteContext, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const { id } = await context.params;
  if (!uuid.test(id ?? "")) return adminError(404, "PRODUCT_NOT_FOUND", "The requested product could not be found.");
  if (request.method === "GET") return returnApi(request, await callAdminApi(request, `/v1/admin/catalog/products/${id}`, "GET", "session", undefined, dependencies));
  if (request.method === "DELETE") return returnApi(request, await callAdminApi(request, `/v1/admin/catalog/products/${id}`, "DELETE", "session", undefined, dependencies));
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  if (request.method === "PUT") {
    if (Object.keys(body).length === 0 || !validProduct(body, true) || (body.categoryId !== undefined && (typeof body.categoryId !== "string" || !uuid.test(body.categoryId)))) return adminError(400, "PRODUCT_INPUT_INVALID", "Review the product details and try again.");
    return returnApi(request, await callAdminApi(request, `/v1/admin/catalog/products/${id}`, "PUT", "session", body, dependencies));
  }
  if (request.method === "PATCH") {
    if (Object.keys(body).length !== 1 || !["draft", "published", "archived"].includes(String(body.status))) return adminError(400, "PRODUCT_STATUS_INVALID", "Review the product status and try again.");
    return returnApi(request, await callAdminApi(request, `/v1/admin/catalog/products/${id}/status`, "PATCH", "session", body, dependencies));
  }
  return adminError(405, "METHOD_NOT_ALLOWED");
}

export async function variantsRoute(request: Request, context: RouteContext, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const { productId } = await context.params;
  if (!uuid.test(productId ?? "")) return adminError(404, "PRODUCT_NOT_FOUND", "The requested product could not be found.");
  if (request.method === "GET") return returnApi(request, await callAdminApi(request, `/v1/admin/catalog/products/${productId}/variants`, "GET", "session", undefined, dependencies));
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  if (!validVariant(body)) return adminError(400, "VARIANT_INPUT_INVALID", "Review the variant details and try again.");
  return returnApi(request, await callAdminApi(request, `/v1/admin/catalog/products/${productId}/variants`, "POST", "session", body, dependencies));
}

export async function variantByIdRoute(request: Request, context: RouteContext, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const { id } = await context.params;
  if (!uuid.test(id ?? "")) return adminError(404, "VARIANT_NOT_FOUND", "The requested variant could not be found.");
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  if (Object.keys(body).length === 0 || !validVariant(body, true)) return adminError(400, "VARIANT_INPUT_INVALID", "Review the variant details and try again.");
  return returnApi(request, await callAdminApi(request, `/v1/admin/catalog/variants/${id}`, "PUT", "session", body, dependencies));
}

export async function productMediaRoute(request: Request, context: RouteContext, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const { productId } = await context.params;
  if (!uuid.test(productId ?? "")) return adminError(404, "PRODUCT_NOT_FOUND", "The requested product could not be found.");
  const path = `/v1/admin/catalog/products/${productId}/media`;
  if (request.method === "GET") return returnApi(request, await callAdminApi(request, path, "GET", "session", undefined, dependencies));
  if (request.method !== "POST") return adminError(405, "METHOD_NOT_ALLOWED");
  const declaredLength = request.headers.get("content-length");
  if (declaredLength && (!/^\d+$/.test(declaredLength) || Number(declaredLength) > 10 * 1024 * 1024 + 64 * 1024)) return adminError(413, "REQUEST_TOO_LARGE");
  let form: FormData;
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data\s*;\s*boundary=/i.test(contentType)) return adminError(415, "CONTENT_TYPE_UNSUPPORTED", "Send one image as a multipart form.");
  const reader = request.body?.getReader();
  if (!reader) return adminError(400, "IMAGE_INPUT_INVALID");
  const chunks: Uint8Array[] = []; let read = 0;
  try {
    while (true) {
      const next = await reader.read(); if (next.done) break;
      read += next.value.byteLength;
      if (read > 10 * 1024 * 1024 + 64 * 1024) { await reader.cancel(); return adminError(413, "REQUEST_TOO_LARGE"); }
      chunks.push(next.value);
    }
    form = await new Response(new Blob(chunks.map((chunk) => Buffer.from(chunk))), { headers: { "content-type": contentType } }).formData();
  } catch { return adminError(400, "IMAGE_INPUT_INVALID", "Choose a valid image file and try again."); }
  if ([...form.keys()].some((key) => key !== "file" && key !== "altText") || form.getAll("file").length !== 1 || form.getAll("altText").length !== 1) return adminError(400, "IMAGE_INPUT_INVALID", "Choose one image and provide alternative text.");
  const file = form.get("file"); const altText = form.get("altText");
  if (!(file instanceof File) || typeof altText !== "string" || !file.size || file.size > 10 * 1024 * 1024) return adminError(file instanceof File && file.size > 10 * 1024 * 1024 ? 413 : 400, "IMAGE_INPUT_INVALID", "Choose one image no larger than 10 MB and provide alternative text.");
  const safeForm = new FormData(); safeForm.set("file", file, file.name); safeForm.set("altText", altText);
  return returnApi(request, await callAdminApi(request, path, "POST", "session", safeForm, dependencies));
}

export async function productMediaByIdRoute(request: Request, context: RouteContext, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const { id } = await context.params;
  if (!uuid.test(id ?? "")) return adminError(404, "PRODUCT_MEDIA_NOT_FOUND", "The requested product image could not be found.");
  if (request.method === "DELETE") return returnApi(request, await callAdminApi(request, `/v1/admin/catalog/media/${id}`, "DELETE", "session", undefined, dependencies));
  if (request.method !== "PUT") return adminError(405, "METHOD_NOT_ALLOWED");
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  if (!Object.keys(body).length || Object.keys(body).some((key) => key !== "altText" && key !== "position") || (body.altText !== undefined && (typeof body.altText !== "string" || !body.altText.trim() || body.altText.length > 500)) || (body.position !== undefined && (!Number.isSafeInteger(body.position) || (body.position as number) < 0 || (body.position as number) > 1000))) return adminError(400, "IMAGE_INPUT_INVALID", "Review the image details and try again.");
  return returnApi(request, await callAdminApi(request, `/v1/admin/catalog/media/${id}`, "PUT", "session", body, dependencies));
}
