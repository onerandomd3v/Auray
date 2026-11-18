import assert from "node:assert/strict";
import test from "node:test";
import type { CatalogueAdapter } from "../src/catalogue/adapter";
import { unavailableCatalogueAdapter } from "../src/catalogue/adapter";
import { ProductsPage } from "../src/catalogue/products-page";
import type { Product } from "../src/catalogue/types";
import { deferred, BareShell, testing, validCategory, validProduct, validProductPage } from "./interaction-test-setup";

async function chooseStatusAction(label: string) {
  testing.fireEvent.click(await testing.screen.findByRole("button", { name: "More actions for Linen Set" }));
  testing.fireEvent.click(await testing.screen.findByRole("menuitem", { name: label }));
}

test("product status confirmation stays pending, rejects duplicate submission and closes after success", async () => {
  const product = validProduct();
  const save = deferred<Product>();
  let calls = 0;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [validCategory()]; },
    async listProducts() { return validProductPage([product]); },
    async setProductStatus() { calls += 1; return save.promise; },
  };
  testing.render(<ProductsPage adapter={adapter} Shell={BareShell} />);
  await chooseStatusAction("Publish");
  const dialog = testing.screen.getByRole("dialog", { name: "Publish Linen Set?" });
  const confirm = testing.within(dialog).getByRole("button", { name: "Publish product" });
  testing.fireEvent.click(confirm);
  await testing.screen.findByRole("button", { name: "Working…" });
  assert.equal((confirm as HTMLButtonElement).disabled, true);
  assert.equal(confirm.getAttribute("aria-busy"), "true");
  assert.equal((testing.screen.getByRole("dialog", { name: "Publish Linen Set?" }) as HTMLDialogElement).open, true);
  testing.fireEvent(testing.screen.getByRole("dialog", { name: "Publish Linen Set?" }), new Event("cancel", { bubbles: false, cancelable: true }));
  assert.equal((testing.screen.getByRole("dialog", { name: "Publish Linen Set?" }) as HTMLDialogElement).open, true, "Escape cannot dismiss while a mutation is pending");
  testing.fireEvent.click(confirm);
  assert.equal(calls, 1);

  await testing.act(async () => {
    save.resolve(validProduct({ status: "published", publishedAt: "2026-11-18T00:00:00.000Z" }));
    await save.promise;
  });
  await testing.waitFor(() => assert.equal(testing.screen.queryByRole("dialog", { name: "Publish Linen Set?" }), null));
  assert.ok(testing.screen.getByText("Linen Set is now published."));
});

test("failed product status update keeps the dialog open with an error and permits retry", async () => {
  const product = validProduct();
  const failedSave = deferred<Product>();
  const retriedSave = deferred<Product>();
  let calls = 0;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [validCategory()]; },
    async listProducts() { return validProductPage([product]); },
    async setProductStatus() {
      calls += 1;
      return calls === 1 ? failedSave.promise : retriedSave.promise;
    },
  };
  testing.render(<ProductsPage adapter={adapter} Shell={BareShell} />);
  await chooseStatusAction("Publish");
  const dialog = testing.screen.getByRole("dialog", { name: "Publish Linen Set?" });
  testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Publish product" }));

  await testing.screen.findByRole("button", { name: "Working…" });
  await testing.act(async () => {
    failedSave.reject(new Error("Temporary status failure"));
    await failedSave.promise.catch(() => undefined);
  });
  await testing.within(dialog).findByRole("alert");
  assert.equal((testing.screen.getByRole("dialog", { name: "Publish Linen Set?" }) as HTMLDialogElement).open, true);
  testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Publish product" }));
  await testing.screen.findByRole("button", { name: "Working…" });
  await testing.act(async () => {
    retriedSave.resolve(validProduct({ status: "published" }));
    await retriedSave.promise;
  });
  await testing.waitFor(() => assert.equal(testing.screen.queryByRole("dialog", { name: "Publish Linen Set?" }), null));
  assert.equal(calls, 2);
});
