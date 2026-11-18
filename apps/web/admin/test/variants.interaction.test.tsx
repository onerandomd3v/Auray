import assert from "node:assert/strict";
import test from "node:test";
import { useState } from "react";
import type { CatalogueAdapter } from "../src/catalogue/adapter";
import { unavailableCatalogueAdapter } from "../src/catalogue/adapter";
import { VariantRow, VariantsEditor } from "../src/catalogue/variants-editor";
import { deferred, testing, validProduct, validVariant } from "./interaction-test-setup";
import { CatalogueError } from "../src/catalogue/errors";
import { validateOnHand } from "../src/catalogue/inventory-validation";

function ManagedVariantRow({ adapter, initial = validVariant(), refreshInventory }: { adapter: CatalogueAdapter; initial?: ReturnType<typeof validVariant>; refreshInventory?: () => Promise<ReturnType<typeof validVariant>[] | undefined> }) {
  const [variant, setVariant] = useState(initial);
  return <VariantRow adapter={adapter} variant={variant} onSaved={setVariant} refreshInventory={refreshInventory} />;
}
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

test("stock quantities accept only integers in the API's non-negative int4 range", () => {
  assert.deepEqual(validateOnHand("0"), { value: 0 });
  assert.deepEqual(validateOnHand("2147483647"), { value: 2_147_483_647 });
  for (const invalid of ["", "-1", "1.5", "1e3", "2147483648", " 2"]) {
    assert.ok("error" in validateOnHand(invalid), `${invalid} should be rejected`);
  }
});

test("stock saves send only onHand, update the authoritative count, and can be cancelled independently", async () => {
  const calls: unknown[] = [];
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async updateVariant(id, input) {
      calls.push([id, input]);
      return validVariant({ onHand: input.onHand ?? 0 });
    },
  };
  testing.render(<ManagedVariantRow adapter={adapter} initial={validVariant({ onHand: 7 })} />);
  const stock = testing.screen.getByLabelText("On hand quantity") as HTMLInputElement;
  testing.fireEvent.change(stock, { target: { value: "12" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Save stock" }));
  await testing.screen.findByText("Stock saved.");
  assert.deepEqual(calls, [[validVariant().id, { onHand: 12 }]]);
  assert.equal(testing.screen.getByLabelText(`Current stock on hand for ${validVariant().sku}`).textContent, "12");

  testing.fireEvent.change(stock, { target: { value: "13" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Cancel" }));
  assert.equal(stock.value, "12", "cancel resets to the latest server value");
  assert.equal(calls.length, 1, "cancel does not send an update");
});

test("stock conflict refreshes authoritative inventory and retains the attempted quantity for review", async () => {
  let refreshes = 0;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async updateVariant() { throw new CatalogueError("Reservation conflict", "CONFLICT", 409); },
  };
  testing.render(<ManagedVariantRow
    adapter={adapter}
    initial={validVariant({ onHand: 8 })}
    refreshInventory={async () => { refreshes += 1; return [validVariant({ onHand: 5 })]; }}
  />);
  const stock = testing.screen.getByLabelText("On hand quantity") as HTMLInputElement;
  testing.fireEvent.change(stock, { target: { value: "4" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Save stock" }));
  await testing.screen.findByText("Inventory refreshed. Review the current on-hand count before saving again.");
  assert.equal(refreshes, 1);
  assert.equal(stock.value, "4", "failed draft remains available for correction");
  assert.equal(testing.screen.getByLabelText(`Current stock on hand for ${validVariant().sku}`).textContent, "5");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Cancel" }));
  assert.equal(stock.value, "5", "cancel uses refreshed server inventory");
});

test("failed stock save preserves its draft and prevents duplicate submissions", async () => {
  const pending = deferred<ReturnType<typeof validVariant>>();
  let calls = 0;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async updateVariant() { calls += 1; return pending.promise; },
  };
  testing.render(<ManagedVariantRow adapter={adapter} />);
  const stock = testing.screen.getByLabelText("On hand quantity") as HTMLInputElement;
  testing.fireEvent.change(stock, { target: { value: "19" } });
  const save = testing.screen.getByRole("button", { name: "Save stock" });
  testing.fireEvent.click(save);
  testing.fireEvent.click(save);
  assert.equal(calls, 1);
  await testing.act(async () => {
    pending.reject(new Error("Temporary inventory failure"));
    await pending.promise.catch(() => undefined);
  });
  await testing.screen.findByText("We could not complete that request. Your entered values are still here; try again.");
  assert.equal(stock.value, "19");
});
