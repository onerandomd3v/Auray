import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AdminHomePage } from "../../src/catalogue/admin-home";
import { CatalogueError, userMessage } from "../../src/catalogue/errors";
import { attemptSave } from "../../src/catalogue/form-save";
import { koboToNgn, koboToNgnInput, ngnToKobo } from "../../src/catalogue/money";
import { mockCategories, mockProducts } from "../support/catalogue/mock-fixtures";
import { mockCatalogueAdapter } from "../support/catalogue/mock-adapter";
import { validateCategory, validateProduct, validateVariant } from "../../src/catalogue/validation";
import { suggestVariantSku } from "../../src/catalogue/sku";
import { Feedback, LoadingState, EmptyState } from "../../src/components/feedback";
import { TextField } from "../../src/components/form-field";
import { getCatalogueAdapter, resolveCatalogueAdapter, unavailableCatalogueAdapter } from "../../src/catalogue/adapter";
import { descendantCategoryIds, wouldCreateCategoryCycle } from "../../src/catalogue/category-hierarchy";
import { hasDraftChanges, SubmissionLock } from "../../src/catalogue/form-save";
import { shouldConfirmUnsavedNavigation } from "../../src/catalogue/navigation-guard";
import { RequestSequence, resetAfterStatusMutation } from "../../src/catalogue/pagination";
import { statusConfirmation } from "../../src/catalogue/status-confirmation";
import { normalizeProductSearch, productSearchLimit } from "../../src/catalogue/search";

test("category and product form validation mirrors API field limits", () => {
  const category = { name: "", slug: "Category Name", sortOrder: 1.2 };
  assert.deepEqual(Object.keys(validateCategory(category)).sort(), ["name", "slug", "sortOrder"]);
  const validCategory = { name: "Linen", slug: "linen", sortOrder: 0 };
  assert.deepEqual(validateCategory(validCategory), {});

  const invalidProduct = { categoryId: "bad-id", slug: "UPPER CASE", name: "" };
  assert.deepEqual(Object.keys(validateProduct(invalidProduct)).sort(), ["categoryId", "name", "slug"]);
  assert.deepEqual(validateProduct({ categoryId: mockCategories[2].id, slug: "linen-set", name: "Linen set" }, mockCategories), {});
  assert.equal(validateProduct({ categoryId: mockCategories[0].id, slug: "linen-set", name: "Linen set" }, mockCategories).categoryId, "Choose a subcategory under a primary category.");
  assert.deepEqual(validateProduct({ categoryId: mockCategories[0].id, slug: "legacy-item", name: "Legacy item" }, mockCategories, mockCategories[0].id), {}, "existing direct-primary assignments remain editable until the owner chooses a subcategory");
  const legacyGrandchild = { ...mockCategories[2], id: "10000000-0000-4000-8000-000000000005", parentId: mockCategories[2].id };
  const categoriesWithLegacyGrandchild = [...mockCategories, legacyGrandchild];
  assert.equal(validateProduct({ categoryId: legacyGrandchild.id, slug: "new-grandchild-item", name: "New grandchild item" }, categoriesWithLegacyGrandchild).categoryId, "Choose a subcategory under a primary category.", "legacy grandchildren cannot be selected for new assignments");
  assert.deepEqual(validateProduct({ categoryId: legacyGrandchild.id, slug: "legacy-grandchild-item", name: "Legacy grandchild item" }, categoriesWithLegacyGrandchild, legacyGrandchild.id), {}, "an existing legacy grandchild assignment remains selectable while editing");
  assert.equal(validateProduct({ categoryId: mockCategories[2].id, slug: "a".repeat(181), name: "x" }, mockCategories).slug, "Use lowercase letters, numbers and single hyphens.");
});

test("variant configuration validates SKU, size, colour and safe integer kobo", () => {
  assert.deepEqual(validateVariant({ sku: "SKU-1", size: "M", color: "Olive", priceKobo: 250050 }), {});
  assert.equal(validateVariant({ sku: "", size: "", color: "", priceKobo: -1 }).sku, "Enter a SKU up to 100 characters.");
  assert.equal(validateVariant({ sku: "SKU", size: "M", color: "Olive", priceKobo: Number.MAX_SAFE_INTEGER + 1 }).priceKobo, "Enter a non-negative NGN price with up to two decimal places.");
});

test("SKU suggestions normalize product, colour and size and resolve known collisions", () => {
  assert.equal(suggestVariantSku("linen-set", "M", "Olive Green", []), "LINEN-SET-OLIVE-GREEN-M");
  assert.equal(suggestVariantSku("linen-set", "M", "Olive Green", ["LINEN-SET-OLIVE-GREEN-M"]), "LINEN-SET-OLIVE-GREEN-M-2");
  assert.notEqual(suggestVariantSku("linen-wrap", "M", "Olive Green", []), "LINEN-SET-OLIVE-GREEN-M");
  assert.ok(suggestVariantSku("x".repeat(180), "One size", "Écru", []).length <= 100);
});

test("structured variant conflicts show distinct actionable catalogue feedback", () => {
  assert.equal(userMessage(new CatalogueError("SKU conflict", "SKU_CONFLICT", 409)), "That SKU is already in use. Enter a different SKU and try again.");
  assert.equal(userMessage(new CatalogueError("Option conflict", "VARIANT_OPTIONS_CONFLICT", 409)), "A variant with this size and colour already exists for this product. Change the size or colour.");
});

test("NGN input converts to integer kobo and string responses format exactly", () => {
  assert.equal(ngnToKobo("125.5"), 12550);
  assert.equal(ngnToKobo("0.01"), 1);
  assert.equal(ngnToKobo("1.001"), null);
  assert.equal(ngnToKobo("-2"), null);
  assert.equal(koboToNgnInput("12550"), "125.50");
  assert.equal(koboToNgn("1250050"), "₦12,500.50");
  assert.equal(koboToNgn("9007199254740991"), "₦90,071,992,547,409.91");
});

test("product status actions follow only the API lifecycle", async () => {
  const product = await mockCatalogueAdapter.getProduct("20000000-0000-4000-8000-000000000001");
  assert.equal((await mockCatalogueAdapter.setProductStatus(product.id, "published")).status, "published");
  assert.equal((await mockCatalogueAdapter.setProductStatus(product.id, "archived")).status, "archived");
  assert.equal((await mockCatalogueAdapter.setProductStatus(product.id, "draft")).status, "draft");
  await assert.rejects(mockCatalogueAdapter.setProductStatus(product.id, "published").then(() => mockCatalogueAdapter.setProductStatus(product.id, "draft")), (error: unknown) => error instanceof CatalogueError && error.status === 409);
});

test("category create, edit and deletion use the supported API actions", async () => {
  const created = await mockCatalogueAdapter.createCategory({ name: "Test grouping", slug: "test-grouping", description: null, parentId: null, sortOrder: 20, isActive: true });
  assert.equal(created.sortOrder, 20);
  const updated = await mockCatalogueAdapter.updateCategory(created.id, { name: "Updated grouping", sortOrder: 2, isActive: false });
  assert.equal(updated.name, "Updated grouping");
  assert.equal(updated.isActive, false);
  assert.equal("deleteCategory" in mockCatalogueAdapter, true);
});

test("category hierarchy allows valid nesting and rejects self or descendant parents", async () => {
  const root = await mockCatalogueAdapter.createCategory({ name: "Cycle root", slug: "cycle-root", parentId: null, sortOrder: 0, isActive: true });
  const child = await mockCatalogueAdapter.createCategory({ name: "Cycle child", slug: "cycle-child", parentId: root.id, sortOrder: 0, isActive: true });
  const grandchild = await mockCatalogueAdapter.createCategory({ name: "Cycle grandchild", slug: "cycle-grandchild", parentId: child.id, sortOrder: 0, isActive: true });
  const hierarchy = [root, child, grandchild];

  assert.equal(wouldCreateCategoryCycle(hierarchy, grandchild.id, root.id), false);
  assert.deepEqual(descendantCategoryIds(hierarchy, root.id), new Set([child.id, grandchild.id]));
  assert.equal(wouldCreateCategoryCycle(hierarchy, root.id, root.id), true);
  assert.equal(wouldCreateCategoryCycle(hierarchy, root.id, grandchild.id), true);
  await assert.rejects(mockCatalogueAdapter.updateCategory(root.id, { parentId: root.id }), { status: 400 });
  await assert.rejects(mockCatalogueAdapter.updateCategory(root.id, { parentId: grandchild.id }), { status: 400 });
});

test("product creation and editing preserve the API status lifecycle", async () => {
  const created = await mockCatalogueAdapter.createProduct({
    categoryId: mockCategories[2].id,
    slug: "remediation-test-product",
    name: "Remediation Test Product",
    description: "Before edit",
  });
  assert.equal(created.status, "draft");
  assert.equal(created.description, "Before edit");

  const updated = await mockCatalogueAdapter.updateProduct(created.id, { name: "Edited Test Product", description: "After edit" });
  assert.equal(updated.id, created.id);
  assert.equal(updated.name, "Edited Test Product");
  assert.equal(updated.description, "After edit");
  assert.equal((await mockCatalogueAdapter.getProduct(created.id)).status, "draft");
});

test("product filters and opaque cursor pagination preserve page order", async () => {
  const first = await mockCatalogueAdapter.listProducts({ q: "sample", limit: 1 });
  assert.equal(first.data.length, 1);
  assert.ok(first.meta.nextCursor);
  const second = await mockCatalogueAdapter.listProducts({ q: "sample", limit: 1, cursor: first.meta.nextCursor! });
  assert.equal(second.data.length, 1);
  assert.notEqual(first.data[0].id, second.data[0].id);
  const archived = await mockCatalogueAdapter.listProducts({ status: "archived" });
  assert.ok(archived.data.every((item) => item.status === "archived"));
  await assert.rejects(mockCatalogueAdapter.listProducts({ cursor: "not-a-mock-cursor" }), { status: 400 });
});

test("product search is trimmed and capped at 120 characters", () => {
  assert.equal(normalizeProductSearch("  Linen  "), "Linen");
  assert.equal(normalizeProductSearch("x".repeat(productSearchLimit + 40)).length, 120);
  assert.equal(normalizeProductSearch("   "), "");
});

test("status confirmations are explicit and filtered mutations reset only pagination state", () => {
  assert.deepEqual(statusConfirmation("published", "Linen Set"), {
    title: "Publish Linen Set?",
    description: "This product will become visible in the storefront.",
    confirmLabel: "Publish product",
    tone: "primary",
  });
  assert.deepEqual(statusConfirmation("archived", "Linen Set"), {
    title: "Archive Linen Set?",
    description: "This product will no longer be visible in the storefront.",
    confirmLabel: "Archive product",
    tone: "danger",
  });
  const query = { status: "draft" as const, q: "linen", categoryId: "category-id", limit: 24 };
  assert.deepEqual(resetAfterStatusMutation(query, "published"), { cursor: null, history: [] });
  assert.deepEqual(query, { status: "draft", q: "linen", categoryId: "category-id", limit: 24 });
  assert.equal(resetAfterStatusMutation(query, "draft"), null);
});

test("filtered pagination restarts after changing the product that anchors the next cursor", async () => {
  const created = await Promise.all([1, 2, 3].map((index) => mockCatalogueAdapter.createProduct({
    categoryId: mockCategories[2].id,
    slug: `cursor-anchor-product-${index}`,
    name: `Cursor Anchor Product ${index}`,
  })));
  const query = { status: "draft" as const, q: "Cursor Anchor", limit: 2 };
  const firstPage = await mockCatalogueAdapter.listProducts(query);
  assert.ok(firstPage.meta.nextCursor);
  const anchor = firstPage.data.at(-1)!;

  await mockCatalogueAdapter.setProductStatus(anchor.id, "published");
  const reset = resetAfterStatusMutation(query, "published");
  assert.deepEqual(reset, { cursor: null, history: [] });
  const refreshed = await mockCatalogueAdapter.listProducts({ ...query, cursor: reset?.cursor ?? undefined });
  assert.equal(refreshed.data.length, 2);
  assert.ok(refreshed.data.every((product) => product.status === "draft"));
  assert.ok(created.some((product) => refreshed.data.some((row) => row.id === product.id)));
});

test("request sequence invalidation prevents an older response from replacing refreshed results", () => {
  const sequence = new RequestSequence();
  const oldRead = sequence.begin();
  sequence.invalidate();
  const refreshedRead = sequence.begin();
  assert.equal(sequence.isCurrent(oldRead), false);
  assert.equal(sequence.isCurrent(refreshedRead), true);
});

test("dirty form comparison does not warn for unchanged or reverted values", () => {
  const initial = { name: "Linen", slug: "linen" };
  assert.equal(hasDraftChanges(initial, initial), false);
  assert.equal(hasDraftChanges({ ...initial, name: "Changed" }, initial), true);
  assert.equal(hasDraftChanges({ name: "Linen", slug: "linen" }, initial), false);
});

test("unsaved navigation guard protects internal routes but allows same-page and external links", () => {
  const current = "https://admin.example/products/123";
  assert.equal(shouldConfirmUnsavedNavigation(false, current, "https://admin.example/categories"), false);
  assert.equal(shouldConfirmUnsavedNavigation(true, current, "https://admin.example/products/123#variants"), false);
  assert.equal(shouldConfirmUnsavedNavigation(true, current, "https://shop.example/products"), false);
  assert.equal(shouldConfirmUnsavedNavigation(true, current, "https://admin.example/categories"), true);
  assert.equal(shouldConfirmUnsavedNavigation(true, current, "https://admin.example/products?q=linen"), true);
});

test("submission lock prevents duplicate mutations while one is pending", () => {
  const lock = new SubmissionLock();
  assert.equal(lock.tryAcquire(), true);
  assert.equal(lock.tryAcquire(), false);
  lock.release();
  assert.equal(lock.tryAcquire(), true);
  lock.release();
});

test("adapter initialization failure can be retried after a transient import error", async () => {
  let attempts = 0;
  const load = async () => {
    attempts += 1;
    if (attempts === 1) throw new Error("Temporary chunk load failure");
    return unavailableCatalogueAdapter;
  };

  const first = await resolveCatalogueAdapter(load);
  assert.equal(first.adapter, null);
  assert.match(String(first.error), /Temporary chunk load failure/);
  const retry = await resolveCatalogueAdapter(load);
  assert.equal(retry.adapter, unavailableCatalogueAdapter);
  assert.equal(retry.error, null);
  assert.equal(attempts, 2);
});

test("variant writes send numeric price and read decimal string responses", async () => {
  const created = await mockCatalogueAdapter.createVariant(mockProducts[0].id, { sku: "TEST-NEW-VARIANT", size: "L", color: "Ivory", colorCode: null, priceKobo: 2550750 });
  assert.equal(typeof created.priceKobo, "string");
  assert.equal(created.priceKobo, "2550750");
  assert.equal(created.onHand, 0);
  const updated = await mockCatalogueAdapter.updateVariant(created.id, { size: "XL", priceKobo: 2560000, isActive: false });
  assert.equal(updated.priceKobo, "2560000");
  assert.equal(updated.isActive, false);
  assert.equal(updated.onHand, 0);
});

test("failed writes preserve the submitted draft without changing the mock catalogue", async () => {
  const draft = { name: "Unsent sample", slug: "unsent-sample" };
  const before = mockProducts.length;
  const result = await attemptSave(draft, async () => { throw new Error("Temporary save failure"); });
  assert.equal(result.ok, false);
  if (result.ok) assert.fail("The simulated write should fail.");
  assert.equal(result.draft, draft);
  assert.equal(mockProducts.length, before);
});

test("runtime adapter fails closed without browser session context even when obsolete mock mode is set", async () => {
  const previous = process.env.NODE_ENV;
  const previousMode = process.env.NEXT_PUBLIC_ADMIN_DATA_MODE;
  Object.defineProperty(process.env, "NODE_ENV", { value: "production", configurable: true, enumerable: true, writable: true });
  process.env.NEXT_PUBLIC_ADMIN_DATA_MODE = "mock";
  try {
    const adapter = await getCatalogueAdapter();
    assert.equal(adapter, unavailableCatalogueAdapter);
    await assert.rejects(adapter.listProducts({}), { code: "ADMIN_INTEGRATION_UNAVAILABLE", status: 503 });
    await assert.rejects(adapter.listProductMedia("product-id"), { code: "ADMIN_INTEGRATION_UNAVAILABLE", status: 503 });
    await assert.rejects(adapter.uploadProductMedia("product-id", {} as File, "Alt text"), { code: "ADMIN_INTEGRATION_UNAVAILABLE", status: 503 });
    await assert.rejects(adapter.updateVariant("variant-id", { onHand: 1 }), { code: "ADMIN_INTEGRATION_UNAVAILABLE", status: 503 });
  } finally {
    if (previous === undefined) Reflect.deleteProperty(process.env, "NODE_ENV");
    else Object.defineProperty(process.env, "NODE_ENV", { value: previous, configurable: true, enumerable: true, writable: true });
    if (previousMode === undefined) delete process.env.NEXT_PUBLIC_ADMIN_DATA_MODE;
    else process.env.NEXT_PUBLIC_ADMIN_DATA_MODE = previousMode;
  }
});

test("loading, empty, error and success states expose accessible roles", () => {
  assert.match(renderToStaticMarkup(<LoadingState label="Loading products" />), /role="status"/);
  assert.match(renderToStaticMarkup(<EmptyState title="No products">Create one to begin.</EmptyState>), /No products/);
  assert.match(renderToStaticMarkup(<Feedback title="Products could not be loaded"><p>Try again.</p></Feedback>), /role="alert"/);
  assert.match(renderToStaticMarkup(<Feedback tone="success" title="Saved">Product details saved.</Feedback>), /role="status"/);
});

test("form controls connect visible labels and field errors", () => {
  const markup = renderToStaticMarkup(<TextField id="name" label="Product name" error="Enter a name." value="" onChange={() => undefined} />);
  assert.match(markup, /for="name"/);
  assert.match(markup, /aria-invalid="true"/);
  assert.match(markup, /aria-describedby="name-error"/);
  assert.match(markup, /id="name-error"/);
});

test("admin shell renders catalogue navigation", () => {
  const markup = renderToStaticMarkup(<AdminHomePage />);
  assert.match(markup, /Auray Admin home/);
  assert.match(markup, /Products/);
  assert.match(markup, /Categories/);
  assert.match(markup, /aria-label="Main navigation"/);
  assert.match(markup, /href="\/settings"/);
  assert.ok(markup.includes("openai-knot.svg"));
  assert.match(markup, /Contents/);
  assert.match(markup, /Coming soon/);
  assert.doesNotMatch(markup, /href="[^"]*contents/i);
  assert.ok(markup.indexOf("MCP") < markup.indexOf("Settings"));
  assert.ok(markup.indexOf("Contents") < markup.indexOf("Policies"));
});
