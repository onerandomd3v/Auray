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

test("new variant SKU follows size and colour until the owner overrides it", async () => {
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listVariants() { return [validVariant({ sku: "LINEN-SET-OLIVE-M" })]; },
    async createVariant(_productId, input) { return validVariant({ ...input, priceKobo: String(input.priceKobo) }); },
  };
  testing.render(<VariantsEditor adapter={adapter} product={validProduct()} />);
  await testing.screen.findByRole("button", { name: "Add variant" });
  const sku = document.getElementById("new-variant-sku") as HTMLInputElement;
  testing.fireEvent.change(document.getElementById("new-variant-color")!, { target: { value: "Olive" } });
  testing.fireEvent.change(document.getElementById("new-variant-size")!, { target: { value: "M" } });
  assert.equal(sku.value, "LINEN-SET-OLIVE-M-2");
  testing.fireEvent.change(sku, { target: { value: "OWNER-CUSTOM-SKU" } });
  testing.fireEvent.change(document.getElementById("new-variant-size")!, { target: { value: "L" } });
  assert.equal(sku.value, "OWNER-CUSTOM-SKU");
});

test("invalid variant creation focuses its first error and preserves entered values on a failed save", async () => {
  const failedSave = deferred<ReturnType<typeof validVariant>>();
  let saveCalls = 0;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listVariants() { return []; },
    async createVariant() { saveCalls += 1; return failedSave.promise; },
  };
  testing.render(<VariantsEditor adapter={adapter} product={validProduct()} />);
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

test("stock Enter submits only the stock form and cannot invoke the metadata save", async () => {
  const calls: unknown[] = [];
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async updateVariant(_id, input) {
      calls.push(input);
      return validVariant({ onHand: input.onHand ?? 7 });
    },
  };
  testing.render(<VariantRow adapter={adapter} variant={validVariant({ onHand: 7 })} onSaved={() => undefined} />);
  const stock = testing.screen.getByLabelText("On hand quantity") as HTMLInputElement;
  testing.fireEvent.change(stock, { target: { value: "9" } });
  const stockForm = testing.screen.getByRole("form", { name: `Stock quantity for ${validVariant().sku}` });
  assert.notEqual(stock.closest("form"), testing.screen.getByRole("form", { name: `Edit variant ${validVariant().sku}` }));
  testing.fireEvent.submit(stockForm);
  await testing.screen.findByText("Stock saved.");
  assert.deepEqual(calls, [{ onHand: 9 }]);
});

test("metadata and stock mutations for one variant cannot overlap", async () => {
  const pendingMetadata = deferred<ReturnType<typeof validVariant>>();
  const calls: unknown[] = [];
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async updateVariant(id, input) {
      calls.push([id, input]);
      if (calls.length === 1) return pendingMetadata.promise;
      return validVariant({ onHand: input.onHand ?? 7 });
    },
  };
  testing.render(<VariantRow adapter={adapter} variant={validVariant({ onHand: 7 })} onSaved={() => undefined} />);
  const stock = testing.screen.getByLabelText("On hand quantity") as HTMLInputElement;
  testing.fireEvent.change(stock, { target: { value: "12" } });
  const metadataForm = testing.screen.getByRole("form", { name: `Edit variant ${validVariant().sku}` });
  testing.fireEvent.submit(metadataForm);
  assert.equal(calls.length, 1);
  testing.fireEvent.submit(stock.closest("form")!);
  assert.equal(calls.length, 1, "the stock update waits while metadata save owns the row lock");
  await testing.act(async () => {
    pendingMetadata.resolve(validVariant({ onHand: 7 }));
    await pendingMetadata.promise;
  });
  testing.fireEvent.submit(stock.closest("form")!);
  await testing.screen.findByText("Stock saved.");
  assert.deepEqual(calls, [
    [validVariant().id, { sku: "LINEN-M", size: "M", color: "Olive", colorCode: null, priceKobo: 1250000, isActive: true }],
    [validVariant().id, { onHand: 12 }],
  ]);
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

test("an older inventory refresh cannot replace a stock save completed while it was pending", async () => {
  const first = validVariant({ id: "variant-conflict", sku: "CONFLICT", onHand: 8 });
  const second = validVariant({ id: "variant-newer", sku: "NEWER", onHand: 3 });
  const pendingRefresh = deferred<ReturnType<typeof validVariant>[]>();
  let reads = 0;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listVariants() {
      reads += 1;
      return reads === 1 ? [first, second] : pendingRefresh.promise;
    },
    async updateVariant(id, input) {
      if (id === first.id) throw new CatalogueError("Reservation conflict", "CONFLICT", 409);
      return validVariant({ ...second, onHand: input.onHand ?? second.onHand });
    },
  };
  testing.render(<VariantsEditor adapter={adapter} product={validProduct()} />);
  await testing.screen.findAllByLabelText("On hand quantity");
  const stocks = testing.screen.getAllByLabelText("On hand quantity") as HTMLInputElement[];
  testing.fireEvent.change(stocks[0]!, { target: { value: "7" } });
  testing.fireEvent.click(testing.screen.getAllByRole("button", { name: "Save stock" })[0]!);
  await testing.screen.findByRole("button", { name: "Refreshing…" });

  testing.fireEvent.change(stocks[1]!, { target: { value: "22" } });
  testing.fireEvent.submit(stocks[1]!.closest("form")!);
  await testing.screen.findByText("Stock saved.");
  await testing.act(async () => {
    pendingRefresh.resolve([first, second]);
    await pendingRefresh.promise;
  });
  assert.equal(testing.screen.getByLabelText("Current stock on hand for NEWER").textContent, "22");
});

test("a stale inventory refresh preserves newer variant metadata and stock", async () => {
  const conflicted = validVariant({ id: "variant-conflict-metadata", sku: "CONFLICT-METADATA", onHand: 8 });
  const editable = validVariant({ id: "variant-editable", sku: "EDITABLE", onHand: 3, size: "S" });
  const pendingRefresh = deferred<ReturnType<typeof validVariant>[]>();
  let latestEditable = editable;
  let reads = 0;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listVariants() {
      reads += 1;
      return reads === 1 ? [conflicted, editable] : pendingRefresh.promise;
    },
    async updateVariant(id, input) {
      if (id === conflicted.id) throw new CatalogueError("Reservation conflict", "CONFLICT", 409);
      latestEditable = validVariant({
        ...latestEditable,
        sku: input.sku ?? latestEditable.sku,
        size: input.size ?? latestEditable.size,
        color: input.color ?? latestEditable.color,
        colorCode: input.colorCode === undefined ? latestEditable.colorCode : input.colorCode,
        priceKobo: input.priceKobo === undefined ? latestEditable.priceKobo : String(input.priceKobo),
        isActive: input.isActive ?? latestEditable.isActive,
        onHand: input.onHand ?? latestEditable.onHand,
      });
      return latestEditable;
    },
  };
  testing.render(<VariantsEditor adapter={adapter} product={validProduct()} />);
  const stockForms = await testing.screen.findAllByRole("form", { name: /^Stock quantity for/ });
  const conflictForm = stockForms[0]!;
  const conflictStock = testing.within(conflictForm).getByLabelText("On hand quantity");
  testing.fireEvent.change(conflictStock, { target: { value: "7" } });
  testing.fireEvent.click(testing.within(conflictForm).getByRole("button", { name: "Save stock" }));
  await testing.screen.findByRole("button", { name: "Refreshing…" });

  const editableForm = testing.screen.getByRole("form", { name: "Edit variant EDITABLE" });
  testing.fireEvent.change(testing.within(editableForm).getByLabelText(/^SKU/), { target: { value: "LATEST-EDITABLE" } });
  testing.fireEvent.submit(editableForm);
  await testing.screen.findByText("Saved");
  const stockForm = testing.screen.getByRole("form", { name: "Stock quantity for LATEST-EDITABLE" });
  testing.fireEvent.change(testing.within(stockForm).getByLabelText("On hand quantity"), { target: { value: "22" } });
  testing.fireEvent.submit(stockForm);
  await testing.screen.findByText("Stock saved.");

  await testing.act(async () => {
    pendingRefresh.resolve([conflicted, editable]);
    await pendingRefresh.promise;
  });
  assert.ok(testing.screen.getByRole("form", { name: "Edit variant LATEST-EDITABLE" }));
  assert.equal(testing.screen.getByLabelText("Current stock on hand for LATEST-EDITABLE").textContent, "22");
});

test("a late earlier inventory refresh cannot replace a newer refresh result", async () => {
  const first = validVariant({ id: "variant-refresh-first", sku: "REFRESH-FIRST", onHand: 8 });
  const second = validVariant({ id: "variant-refresh-second", sku: "REFRESH-SECOND", onHand: 4 });
  const olderRefresh = deferred<ReturnType<typeof validVariant>[]>();
  const newerRefresh = deferred<ReturnType<typeof validVariant>[]>();
  let reads = 0;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listVariants() {
      reads += 1;
      if (reads === 1) return [first, second];
      return reads === 2 ? olderRefresh.promise : newerRefresh.promise;
    },
    async updateVariant() { throw new CatalogueError("Reservation conflict", "CONFLICT", 409); },
  };
  testing.render(<VariantsEditor adapter={adapter} product={validProduct()} />);
  const stocks = await testing.screen.findAllByLabelText("On hand quantity") as HTMLInputElement[];
  testing.fireEvent.change(stocks[0]!, { target: { value: "6" } });
  testing.fireEvent.click(testing.screen.getAllByRole("button", { name: "Save stock" })[0]!);
  await testing.screen.findByRole("button", { name: "Refreshing…" });
  testing.fireEvent.change(stocks[1]!, { target: { value: "2" } });
  testing.fireEvent.submit(stocks[1]!.closest("form")!);
  await testing.screen.findAllByRole("button", { name: "Refreshing…" });
  await testing.act(async () => {
    newerRefresh.resolve([validVariant({ ...first, onHand: 15 }), validVariant({ ...second, onHand: 20 })]);
    await newerRefresh.promise;
  });
  await testing.act(async () => {
    olderRefresh.resolve([validVariant({ ...first, onHand: 5 }), validVariant({ ...second, onHand: 3 })]);
    await olderRefresh.promise;
  });
  assert.equal(testing.screen.getByLabelText("Current stock on hand for REFRESH-FIRST").textContent, "15");
  assert.equal(testing.screen.getByLabelText("Current stock on hand for REFRESH-SECOND").textContent, "20");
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
