import assert from "node:assert/strict";
import test from "node:test";
import type { CatalogueAdapter } from "../../src/catalogue/adapter";
import { unavailableCatalogueAdapter } from "../../src/catalogue/adapter";
import { ProductsPage } from "../../src/catalogue/products-page";
import type { ProductPage } from "../../src/catalogue/types";
import { BareShell, deferred, renderProductEditor, testing, validCategory, validSubcategory, validProduct, validProductPage } from "../support/interaction-test-setup";
test("product editor keeps entered fields after a failed create", async () => {
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [validCategory(), validSubcategory()]; },
    async createProduct() { throw new Error("Temporary product failure"); },
  };
  renderProductEditor(adapter);
  const name = await testing.screen.findByLabelText(/^Product name/) as HTMLInputElement;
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
