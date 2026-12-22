import assert from "node:assert/strict";
import test from "node:test";
import type { CatalogueAdapter } from "../../src/catalogue/adapter";
import { unavailableCatalogueAdapter } from "../../src/catalogue/adapter";
import { ProductsPage } from "../../src/catalogue/products-page";
import type { Product } from "../../src/catalogue/types";
import { deferred, BareShell, testing, validCategory, validSubcategory, validProduct, validProductPage } from "../support/interaction-test-setup";

async function chooseStatusAction(label: string) {
  const mobileList = await testing.screen.findByTestId("mobile-product-list");
  testing.fireEvent.click(testing.within(mobileList).getByRole("button", { name: "More actions for Linen Set" }));
  const actions = testing.within(mobileList).getByRole("dialog", { name: "More actions for Linen Set" });
  testing.fireEvent.click(testing.within(actions).getByRole("menuitem", { name: label }));
}

test("product row actions move edit into the menu and require confirmation before deletion", async () => {
  const product = validProduct({ status: "published" });
  let deleteCalls = 0;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [validCategory(), validSubcategory()]; },
    async listProducts() { return validProductPage([product]); },
    async deleteProduct() { deleteCalls += 1; },
  };
  testing.render(<ProductsPage adapter={adapter} Shell={BareShell} />);
  const mobileList = await testing.screen.findByTestId("mobile-product-list");
  assert.equal(testing.within(mobileList).queryByRole("link", { name: "Edit Linen Set" }), null);
  testing.fireEvent.click(testing.within(mobileList).getByRole("button", { name: "More actions for Linen Set" }));
  const actions = testing.within(mobileList).getByRole("dialog", { name: "More actions for Linen Set" });
  const edit = testing.within(actions).getByRole("menuitem", { name: "Edit product" });
  assert.equal(edit.getAttribute("href"), `/products/${product.id}`);
  testing.fireEvent.click(testing.within(actions).getByRole("menuitem", { name: "Delete product" }));
  const confirmation = testing.screen.getByRole("dialog", { name: "Delete Linen Set?" });
  assert.equal(deleteCalls, 0, "opening the confirmation must not delete the product");
  testing.fireEvent.click(testing.within(confirmation).getByRole("button", { name: "Keep product" }));
  assert.equal(deleteCalls, 0, "cancelling must preserve the product");

  testing.fireEvent.click(testing.within(mobileList).getByRole("button", { name: "More actions for Linen Set" }));
  testing.fireEvent.click(testing.within(testing.within(mobileList).getByRole("dialog", { name: "More actions for Linen Set" })).getByRole("menuitem", { name: "Delete product" }));
  const secondConfirmation = testing.screen.getByRole("dialog", { name: "Delete Linen Set?" });
  testing.fireEvent.click(testing.within(secondConfirmation).getByRole("button", { name: "Delete product" }));
  await testing.waitFor(() => assert.equal(deleteCalls, 1));
  await testing.waitFor(() => assert.equal(testing.screen.queryByRole("dialog", { name: "Delete Linen Set?" }), null));
});

test("product status confirmation stays pending, rejects duplicate submission and closes after success", async () => {
  const product = validProduct({ status: "published" });
  const save = deferred<Product>();
  let calls = 0;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [validCategory(), validSubcategory()]; },
    async listProducts() { return validProductPage([product]); },
    async setProductStatus() { calls += 1; return save.promise; },
  };
  testing.render(<ProductsPage adapter={adapter} Shell={BareShell} />);
  await chooseStatusAction("Archive product");
  const dialog = testing.screen.getByRole("dialog", { name: "Archive Linen Set?" });
  const confirm = testing.within(dialog).getByRole("button", { name: "Archive product" });
  testing.fireEvent.click(confirm);
  await testing.screen.findByRole("button", { name: "Working…" });
  assert.equal((confirm as HTMLButtonElement).disabled, true);
  assert.equal(confirm.getAttribute("aria-busy"), "true");
  assert.equal((testing.screen.getByRole("dialog", { name: "Archive Linen Set?" }) as HTMLDialogElement).open, true);
  testing.fireEvent(testing.screen.getByRole("dialog", { name: "Archive Linen Set?" }), new Event("cancel", { bubbles: false, cancelable: true }));
  assert.equal((testing.screen.getByRole("dialog", { name: "Archive Linen Set?" }) as HTMLDialogElement).open, true, "Escape cannot dismiss while a mutation is pending");
  testing.fireEvent.click(confirm);
  assert.equal(calls, 1);

  await testing.act(async () => {
    save.resolve(validProduct({ status: "archived", publishedAt: "2026-11-18T00:00:00.000Z", archivedAt: "2026-11-18T00:00:00.000Z" }));
    await save.promise;
  });
  await testing.waitFor(() => assert.equal(testing.screen.queryByRole("dialog", { name: "Archive Linen Set?" }), null));
  assert.ok(testing.screen.getByText("Linen Set is now archived."));
});

test("failed product status update keeps the dialog open with an error and permits retry", async () => {
  const product = validProduct({ status: "published" });
  const failedSave = deferred<Product>();
  const retriedSave = deferred<Product>();
  let calls = 0;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [validCategory(), validSubcategory()]; },
    async listProducts() { return validProductPage([product]); },
    async setProductStatus() {
      calls += 1;
      return calls === 1 ? failedSave.promise : retriedSave.promise;
    },
  };
  testing.render(<ProductsPage adapter={adapter} Shell={BareShell} />);
  await chooseStatusAction("Archive product");
  const dialog = testing.screen.getByRole("dialog", { name: "Archive Linen Set?" });
  testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Archive product" }));

  await testing.screen.findByRole("button", { name: "Working…" });
  await testing.act(async () => {
    failedSave.reject(new Error("Temporary status failure"));
    await failedSave.promise.catch(() => undefined);
  });
  await testing.within(dialog).findByRole("alert");
  assert.equal((testing.screen.getByRole("dialog", { name: "Archive Linen Set?" }) as HTMLDialogElement).open, true);
  testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Archive product" }));
  await testing.screen.findByRole("button", { name: "Working…" });
  await testing.act(async () => {
    retriedSave.resolve(validProduct({ status: "archived", archivedAt: "2026-11-18T00:00:00.000Z" }));
    await retriedSave.promise;
  });
  await testing.waitFor(() => assert.equal(testing.screen.queryByRole("dialog", { name: "Archive Linen Set?" }), null));
  assert.equal(calls, 2);
});
