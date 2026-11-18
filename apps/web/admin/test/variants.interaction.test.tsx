import assert from "node:assert/strict";
import test from "node:test";
import type { CatalogueAdapter } from "../src/catalogue/adapter";
import { unavailableCatalogueAdapter } from "../src/catalogue/adapter";
import { VariantRow, VariantsEditor } from "../src/catalogue/variants-editor";
import { deferred, testing, validProduct, validVariant } from "./interaction-test-setup";
test("invalid variant creation focuses its first error and preserves entered values on a failed save", async () => {
  const failedSave = deferred<ReturnType<typeof validVariant>>();
  let saveCalls = 0;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listVariants() { return []; },
    async createVariant() { saveCalls += 1; return failedSave.promise; },
  };
  testing.render(<VariantsEditor adapter={adapter} productId={validProduct().id} />);
  const addButton = await testing.screen.findByRole("button", { name: "Add variant" });
  const form = addButton.closest("form")!;
  testing.fireEvent.submit(form);

  const sku = testing.screen.getByLabelText(/^SKU/) as HTMLInputElement;
  await testing.act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  assert.equal(document.activeElement, sku);
  assert.equal(sku.getAttribute("aria-invalid"), "true");
  assert.match(sku.getAttribute("aria-describedby") ?? "", /new-variant-sku-error/);
  assert.ok(testing.screen.getByText("Enter a SKU up to 100 characters."));

  testing.fireEvent.change(sku, { target: { value: "TEST-SKU" } });
  testing.fireEvent.change(document.getElementById("new-variant-size")!, { target: { value: "M" } });
  testing.fireEvent.change(document.getElementById("new-variant-color")!, { target: { value: "Olive" } });
  testing.fireEvent.change(testing.screen.getByLabelText(/^Price \(NGN\)/), { target: { value: "25.50" } });
  testing.fireEvent.submit(form);
  assert.equal(saveCalls, 1, "valid creation submits through the adapter");
  await testing.act(async () => {
    failedSave.reject(new Error("Temporary variant failure"));
    await failedSave.promise.catch(() => undefined);
  });
  await testing.screen.findByText("We could not complete that request. Your entered values are still here; try again.");
  assert.equal(sku.value, "TEST-SKU");
  assert.equal((testing.screen.getByLabelText(/^Price \(NGN\)/) as HTMLInputElement).value, "25.50");
});

test("invalid variant editing focuses the first invalid field and associates its message", async () => {
  const failedSave = deferred<ReturnType<typeof validVariant>>();
  let saveCalls = 0;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async updateVariant() { saveCalls += 1; return failedSave.promise; },
  };
  testing.render(<VariantRow adapter={adapter} variant={validVariant()} onSaved={() => undefined} />);
  const form = testing.screen.getByRole("form", { name: "Edit variant LINEN-M" });
  const sku = testing.screen.getByLabelText(/^SKU/) as HTMLInputElement;
  testing.fireEvent.change(sku, { target: { value: "" } });
  testing.fireEvent.submit(form);

  await testing.act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  assert.equal(document.activeElement, sku);
  assert.equal(sku.getAttribute("aria-invalid"), "true");
  assert.match(sku.getAttribute("aria-describedby") ?? "", /sku-30000000-0000-4000-8000-000000000001-error/);
  assert.ok(testing.screen.getByText("Enter a SKU up to 100 characters."));
  assert.equal(sku.value, "");

  testing.fireEvent.change(sku, { target: { value: "LINEN-EDITED" } });
  testing.fireEvent.change(testing.screen.getByLabelText(/^Size/), { target: { value: "L" } });
  testing.fireEvent.submit(form);
  assert.equal(saveCalls, 1, "valid edits submit through the adapter");
  await testing.act(async () => {
    failedSave.reject(new Error("Temporary edit failure"));
    await failedSave.promise.catch(() => undefined);
  });
  await testing.screen.findByText("We could not complete that request. Your entered values are still here; try again.");
  assert.equal(sku.value, "LINEN-EDITED");
  assert.equal((testing.screen.getByLabelText(/^Size/) as HTMLInputElement).value, "L");
});
