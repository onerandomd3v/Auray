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
  const name = await testing.screen.findByLabelText(/^Name/) as HTMLInputElement;
  const categorySelect = testing.screen.getByLabelText(/^Category/) as HTMLSelectElement;
  assert.equal([...categorySelect.options].some((option) => option.value === validCategory().id), false);
  assert.equal([...categorySelect.options].some((option) => option.textContent === "Linen Set / Shirts"), true);
  testing.fireEvent.change(categorySelect, { target: { value: validSubcategory().id } });
  testing.fireEvent.change(name, { target: { value: "New Linen Set" } });
  testing.fireEvent.change(testing.screen.getByLabelText(/^Description/), { target: { value: "Soft linen" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Create product" }));

  await testing.screen.findByRole("alert");
  assert.equal(name.value, "New Linen Set");
  assert.equal((testing.screen.getByLabelText(/^Slug/) as HTMLInputElement).value, "new-linen-set");
  assert.equal((testing.screen.getByLabelText(/^Description/) as HTMLTextAreaElement).value, "Soft linen");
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
