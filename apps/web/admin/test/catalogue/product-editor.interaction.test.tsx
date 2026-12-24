import assert from "node:assert/strict";
import test from "node:test";
import type { CatalogueAdapter } from "../../src/catalogue/adapter";
import { unavailableCatalogueAdapter } from "../../src/catalogue/adapter";
import { ProductsPage } from "../../src/catalogue/products-page";
import { ProductEditorPageView } from "../../src/catalogue/product-editor";
import type { ProductMedia, ProductPage } from "../../src/catalogue/types";
import { BareShell, deferred, renderProductEditor, testing, validCategory, validSubcategory, validProduct, validProductPage, validVariant } from "../support/interaction-test-setup";
test("product editor keeps entered fields after a failed create", async () => {
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [validCategory(), validSubcategory()]; },
    async createProduct() { throw new Error("Temporary product failure"); },
  };
  renderProductEditor(adapter);
  await testing.waitFor(() => assert.ok(document.getElementById("product-name"), "saved product details finish loading"));
  const name = document.getElementById("product-name") as HTMLInputElement;
  const categorySelect = testing.screen.getByLabelText(/^Category/) as HTMLSelectElement;
  assert.equal([...categorySelect.options].some((option) => option.value === validCategory().id), false);
  assert.equal([...categorySelect.options].some((option) => option.textContent === "Linen Set / Shirts"), true);
  testing.fireEvent.change(categorySelect, { target: { value: validSubcategory().id } });
  testing.fireEvent.change(name, { target: { value: "New Linen Set" } });
  testing.fireEvent.change(testing.screen.getByLabelText(/^Description/), { target: { value: "Soft linen" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: /Save & continue/ }));
  await testing.screen.findByRole("alert");
  assert.equal(name.value, "New Linen Set");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Show advanced settings" }));
  assert.equal((testing.screen.getByLabelText(/^Product URL/) as HTMLInputElement).value, "new-linen-set");
  assert.equal((testing.screen.getByLabelText(/^Description/) as HTMLTextAreaElement).value, "Soft linen");
});

test("product creation saves its draft once and advances through the guided steps", async () => {
  let createCalls = 0;
  let created: ReturnType<typeof validProduct> | undefined;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [validCategory(), validSubcategory()]; },
    async createProduct(input) { createCalls += 1; created = validProduct({ ...input, id: "created-guided-product", status: "draft" }); return created; },
    async getProduct() { return created ?? validProduct(); },
    async listProductMedia() { return []; },
    async listVariants() { return []; },
  };
  renderProductEditor(adapter);
  testing.fireEvent.change(await testing.screen.findByLabelText(/^Product name/), { target: { value: "Studio Linen Set" } });
  testing.fireEvent.change(testing.screen.getByLabelText(/^Category/), { target: { value: validSubcategory().id } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: /Save & continue/ }));
  await testing.screen.findByRole("heading", { name: "Product images" });
  assert.equal(createCalls, 1);
  assert.equal(created?.slug, "studio-linen-set");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: /Continue to variants/ }));
  await testing.screen.findByRole("heading", { name: "Variants & pricing" });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: /Review product/ }));
  await testing.screen.findByRole("heading", { name: "Review & publish" });
  await testing.screen.findByText("No active prices");
  assert.equal(createCalls, 1, "moving through later steps does not create another draft");
});

test("guided setup returns from images to details, saves edits, and resumes at images", async () => {
  let saved = validProduct({ id: "resumable-product" });
  let creates = 0;
  const updates: string[] = [];
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [validCategory(), validSubcategory()]; },
    async createProduct(input) { creates += 1; saved = validProduct({ ...input, id: "resumable-product" }); return saved; },
    async updateProduct(_id, input) { updates.push(input.description ?? ""); saved = { ...saved, ...input }; return saved; },
    async getProduct() { return saved; },
    async listProductMedia() { return []; },
    async listVariants() { return []; },
  };
  renderProductEditor(adapter);
  testing.fireEvent.change(await testing.screen.findByLabelText(/^Product name/), { target: { value: "Linen Set" } });
  testing.fireEvent.change(testing.screen.getByLabelText(/^Category/), { target: { value: validSubcategory().id } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: /Save & continue/ }));
  await testing.screen.findByRole("heading", { name: "Product images" });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Back" }));
  await testing.screen.findByRole("heading", { name: "Product details" });
  testing.fireEvent.change(testing.screen.getByLabelText(/^Description/), { target: { value: "Updated after review" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: /Save & continue/ }));
  await testing.screen.findByRole("heading", { name: "Product images" });
  assert.equal(creates, 1);
  assert.deepEqual(updates, ["Updated after review"]);
});

test("long generated slug validation reveals and focuses Product URL", async () => {
  const adapter: CatalogueAdapter = { ...unavailableCatalogueAdapter, async listCategories() { return [validCategory(), validSubcategory()]; } };
  renderProductEditor(adapter);
  testing.fireEvent.change(await testing.screen.findByLabelText(/^Product name/), { target: { value: "a".repeat(181) } });
  testing.fireEvent.change(testing.screen.getByLabelText(/^Category/), { target: { value: validSubcategory().id } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: /Save & continue/ }));
  const slug = await testing.screen.findByLabelText(/^Product URL/) as HTMLInputElement;
  await testing.waitFor(() => assert.equal(document.activeElement, slug));
  assert.ok(testing.screen.getByText("Use lowercase letters, numbers and single hyphens."));
});

test("a newer persisted review wins over a delayed Refresh review response", async () => {
  const staleMedia = deferred<ProductMedia[]>();
  const staleImage: ProductMedia = { id: "stale-review-image", productId: "review-race-product", url: "https://example.test/stale.webp", altText: "Stale image", position: 0, storageState: "ready" };
  const staleVariant = validVariant({ sku: "STALE-REVIEW" });
  const currentVariant = validVariant({ sku: "CURRENT-REVIEW" });
  let mediaReads = 0;
  let variantReads = 0;
  let saved = validProduct({ id: "review-race-product" });
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [validCategory(), validSubcategory()]; },
    async createProduct(input) { saved = validProduct({ ...input, id: "review-race-product" }); return saved; },
    async getProduct() { return saved; },
    async listProductMedia() { mediaReads += 1; return mediaReads === 2 ? staleMedia.promise : []; },
    async listVariants() { variantReads += 1; return variantReads === 1 ? [currentVariant] : [staleVariant]; },
  };
  renderProductEditor(adapter);
  testing.fireEvent.change(await testing.screen.findByLabelText(/^Product name/), { target: { value: "Linen Set" } });
  testing.fireEvent.change(testing.screen.getByLabelText(/^Category/), { target: { value: validSubcategory().id } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: /Save & continue/ }));
  await testing.screen.findByRole("heading", { name: "Product images" });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Refresh review" }));
  await testing.waitFor(() => assert.equal(mediaReads, 2));
  testing.fireEvent.click(testing.screen.getByRole("button", { name: /Continue to variants/ }));
  await testing.screen.findByRole("heading", { name: "Variants & pricing" });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: /Review product/ }));
  await testing.screen.findByRole("heading", { name: "Review & publish" });
  await testing.screen.findByText("1 configured, 1 available");
  await testing.screen.findByText("0 image(s)");
  await testing.act(async () => { staleMedia.resolve([staleImage]); await staleMedia.promise; });
  assert.ok(testing.screen.getByText("1 configured, 1 available"));
  assert.ok(testing.screen.getByText("0 image(s)"));
  assert.equal(testing.screen.queryByText("1 image(s)"), null);
  assert.equal(testing.screen.queryByText("0 configured, 0 available"), null);
});

test("publishing during setup changes to published state and leaves management actions available", async () => {
  let saved = validProduct({ id: "publish-journey-product" });
  const replacements: string[] = [];
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [validCategory(), validSubcategory()]; },
    async createProduct(input) { saved = validProduct({ ...input, id: "publish-journey-product" }); return saved; },
    async getProduct() { return saved; },
    async setProductStatus(_id, status) { saved = { ...saved, status }; return saved; },
    async listProductMedia() { return []; },
    async listVariants() { return [validVariant()]; },
  };
  testing.render(<ProductEditorPageView router={{ push: () => undefined, replace: (path) => replacements.push(path) }} catalogue={{ adapter, error: null, isLoading: false, retry: () => undefined }} Shell={BareShell} />);
  testing.fireEvent.change(await testing.screen.findByLabelText(/^Product name/), { target: { value: "Linen Set" } });
  testing.fireEvent.change(testing.screen.getByLabelText(/^Category/), { target: { value: validSubcategory().id } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: /Save & continue/ }));
  await testing.screen.findByRole("heading", { name: "Product images" });
  assert.deepEqual(replacements, ["/products/publish-journey-product?setup=1"]);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: /Continue to variants/ }));
  await testing.screen.findByRole("heading", { name: "Variants & pricing" });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: /Review product/ }));
  await testing.screen.findByRole("heading", { name: "Review & publish" });
  const publishActions = testing.screen.getAllByRole("button", { name: "Publish product" });
  testing.fireEvent.click(publishActions[publishActions.length - 1]!);
  const confirmation = testing.screen.getByRole("dialog");
  testing.fireEvent.click(testing.within(confirmation).getByRole("button", { name: "Publish product" }));
  await testing.screen.findByText("Product is now published.");
  assert.ok(testing.screen.getByRole("button", { name: "Archive product" }));
  assert.ok(testing.screen.getByRole("link", { name: "Back to Products" }));
  assert.ok(testing.screen.getByRole("button", { name: "Continue managing product" }));
  assert.equal(testing.screen.queryByRole("button", { name: "Publish product" }), null);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Continue managing product" }));
  await testing.screen.findByRole("navigation", { name: "Product sections" });
  assert.deepEqual(replacements, ["/products/publish-journey-product?setup=1", "/products/publish-journey-product"]);
});

test("archived setup offers Return to draft instead of a misleading Publish action", async () => {
  let saved = validProduct({ id: "archived-setup-product", status: "archived" });
  const statusChanges: string[] = [];
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [validCategory(), validSubcategory()]; },
    async getProduct() { return saved; },
    async setProductStatus(_id, status) { statusChanges.push(status); saved = { ...saved, status }; return saved; },
    async listProductMedia() { return []; },
    async listVariants() { return [validVariant()]; },
  };
  testing.render(<ProductEditorPageView productId={saved.id} guided router={{ push: () => undefined, replace: () => undefined }} catalogue={{ adapter, error: null, isLoading: false, retry: () => undefined }} Shell={BareShell} />);
  testing.fireEvent.click(await testing.screen.findByRole("button", { name: /Continue to variants/ }));
  await testing.screen.findByRole("heading", { name: "Variants & pricing" });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: /Review product/ }));
  await testing.screen.findByRole("heading", { name: "Review & publish" });
  const returnActions = testing.screen.getAllByRole("button", { name: "Return to draft" });
  assert.equal(returnActions.length, 2, "header and review actions match the archived lifecycle");
  assert.equal(testing.screen.queryByRole("button", { name: "Publish product" }), null);
  testing.fireEvent.click(returnActions[returnActions.length - 1]!);
  await testing.screen.findByText("Product is now draft.");
  assert.deepEqual(statusChanges, ["draft"]);
  assert.equal(testing.screen.getAllByRole("button", { name: "Publish product" }).length, 2);
});

test("same active section keeps drafts protected and confirmed variant discard clears dirty state", async () => {
  const variant = validVariant();
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [validCategory(), validSubcategory()]; },
    async getProduct() { return validProduct(); },
    async listProductMedia() { return []; },
    async listVariants() { return [variant]; },
  };
  testing.render(<ProductEditorPageView productId={validProduct().id} router={{ push: () => undefined, replace: () => undefined }} catalogue={{ adapter, error: null, isLoading: false, retry: () => undefined }} Shell={BareShell} />);
  const imagesSection = await testing.screen.findByRole("button", { name: "Images" });
  testing.fireEvent.click(imagesSection);
  assert.equal(testing.screen.queryByRole("dialog", { name: "Leave without saving?" }), null);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Variants & pricing" }));
  const row = await testing.screen.findByRole("button", { name: /LINEN-M/ });
  testing.fireEvent.click(row);
  const variantDialog = testing.screen.getByRole("dialog");
  testing.fireEvent.change(testing.within(variantDialog).getByLabelText(/^Size/), { target: { value: "L" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Product details" }));
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Leave" }));
  await testing.screen.findByLabelText(/^Product name/);
  const lifecycle = testing.screen.getByRole("button", { name: "Publish product" });
  assert.equal(lifecycle.hasAttribute("disabled"), false);
});

test("confirmed discard resets unsaved Details fields and leaves later navigation unguarded", async () => {
  const product = validProduct({ id: "discard-details-product", name: "Saved Linen Set" });
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [validCategory(), validSubcategory()]; },
    async getProduct() { return product; },
    async listProductMedia() { return []; },
    async listVariants() { return [validVariant()]; },
  };
  testing.render(<ProductEditorPageView productId={product.id} router={{ push: () => undefined, replace: () => undefined }} catalogue={{ adapter, error: null, isLoading: false, retry: () => undefined }} Shell={BareShell} />);
  await testing.waitFor(() => assert.ok(document.getElementById("product-name"), "saved product details finish loading"));
  const name = document.getElementById("product-name") as HTMLInputElement;
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Show advanced settings" }));
  testing.fireEvent.change(name, { target: { value: "Unsaved Linen Set" } });
  testing.fireEvent.change(document.getElementById("product-slug") as HTMLInputElement, { target: { value: "discard-me" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Images" }));
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Leave" }));
  assert.equal(testing.screen.getByRole("button", { name: "Images" }).getAttribute("aria-current"), "page");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Product details" }));
  assert.ok(document.getElementById("product-name"), "Details section is mounted after navigation");
  assert.equal((document.getElementById("product-name") as HTMLInputElement).value, "Saved Linen Set");
  const productUrl = document.getElementById("product-slug") as HTMLInputElement;
  assert.equal(productUrl.value, product.slug);
  testing.fireEvent.change(document.getElementById("product-name") as HTMLInputElement, { target: { value: "Restored Linen Name" } });
  assert.equal(productUrl.value, "restored-linen-name", "discard also resets the manual-slug override for the restored Details draft");
});

test("image save in flight and edits made during it keep section navigation guarded", async () => {
  const image = { id: "edit-image", productId: validProduct().id, url: "https://example.test/image.webp", altText: "Original description", position: 0, storageState: "ready" as const };
  const save = deferred<ReturnType<typeof validProductMedia>>();
  function validProductMedia(altText = "Saved description") {
    return { ...image, altText };
  }
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [validCategory(), validSubcategory()]; },
    async getProduct() { return validProduct(); },
    async listProductMedia() { return [image]; },
    async updateProductMedia(_id, input) { return save.promise.then(() => validProductMedia(input.altText)); },
  };
  testing.render(<ProductEditorPageView productId={validProduct().id} router={{ push: () => undefined, replace: () => undefined }} catalogue={{ adapter, error: null, isLoading: false, retry: () => undefined }} Shell={BareShell} />);
  testing.fireEvent.click(await testing.screen.findByRole("button", { name: "Images" }));
  const description = await testing.screen.findByLabelText("Image description") as HTMLInputElement;
  testing.fireEvent.change(description, { target: { value: "Submitted description" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Save text" }));
  await testing.screen.findByRole("button", { name: "Saving…" });
  testing.fireEvent.change(description, { target: { value: "Original description" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Images" }));
  assert.equal(testing.screen.queryByRole("dialog", { name: "Leave without saving?" }), null, "reselecting the active section does not alter draft protection");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Product details" }));
  assert.ok(testing.screen.getByRole("dialog", { name: "Leave without saving?" }));
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Keep editing" }));
  await testing.act(async () => { save.resolve(validProductMedia()); await save.promise; });
  assert.equal(description.value, "Original description");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Product details" }));
  assert.ok(testing.screen.getByRole("dialog", { name: "Leave without saving?" }));
});

test("stale product page response cannot replace a newer filtered response", async () => {
  const oldRead = deferred<ProductPage>();
  const newRead = deferred<ProductPage>();
  let queryCount = 0;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [validCategory(), validSubcategory()]; },
    listProducts() { queryCount += 1; return queryCount === 1 ? oldRead.promise : newRead.promise; },
  };
  testing.render(<ProductsPage adapter={adapter} Shell={BareShell} />);
  await testing.waitFor(() => assert.equal(queryCount, 1));
  testing.fireEvent.change(testing.screen.getByLabelText("Search"), { target: { value: "linen" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Apply filters" }));
  await testing.waitFor(() => assert.equal(queryCount, 2));

  newRead.resolve(validProductPage([validProduct({ id: "20000000-0000-4000-8000-000000000002", slug: "new-linen", name: "New Linen Result" })]));
  const mobileList = await testing.screen.findByTestId("mobile-product-list");
  await testing.within(mobileList).findByText("New Linen Result");
  oldRead.resolve(validProductPage([validProduct({ name: "Stale Result" })]));
  await testing.waitFor(() => assert.equal(testing.within(mobileList).queryByText("Stale Result"), null));
  assert.ok(testing.within(mobileList).getByText("New Linen Result"));
});
