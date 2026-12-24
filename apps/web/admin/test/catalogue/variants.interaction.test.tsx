import assert from "node:assert/strict";
import test from "node:test";
import { useState } from "react";
import type { CatalogueAdapter } from "../../src/catalogue/adapter";
import { unavailableCatalogueAdapter } from "../../src/catalogue/adapter";
import { VariantRow, VariantsEditor } from "../../src/catalogue/variants-editor";
import { deferred, dom, testing, validProduct, validVariant } from "../support/interaction-test-setup";
import { CatalogueError } from "../../src/catalogue/errors";
import { validateOnHand } from "../../src/catalogue/inventory-validation";

function expandVariantRows() {
  for (const trigger of document.querySelectorAll("[id^='variant-trigger-']")) testing.fireEvent.click(trigger);
}

async function findVariantSummary(sku: string) {
  return testing.screen.findByRole("button", { name: new RegExp(sku) });
}

function ManagedVariantRow({ adapter, initial = validVariant(), refreshInventory }: { adapter: CatalogueAdapter; initial?: ReturnType<typeof validVariant>; refreshInventory?: () => Promise<ReturnType<typeof validVariant>[] | undefined> }) {
  const [variant, setVariant] = useState(initial);
  return <VariantRow adapter={adapter} variant={variant} onSaved={setVariant} refreshInventory={refreshInventory} />;
}

test("variant management presents a prominent add action without expanding a form inline", async () => {
  const emptyAdapter: CatalogueAdapter = { ...unavailableCatalogueAdapter, async listVariants() { return []; } };
  testing.render(<VariantsEditor adapter={emptyAdapter} product={validProduct()} />);
  assert.ok(await testing.screen.findByRole("heading", { name: "Variants & pricing" }));
  testing.fireEvent.click(await testing.screen.findByRole("button", { name: "Add variant" }));
  assert.ok(await testing.screen.findByRole("dialog", { name: "Add variant" }));
  assert.ok(testing.screen.getByLabelText(/^Size/));
});

test("saved variants use compact summaries with price, stock and availability", async () => {
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listVariants() {
      return [
        validVariant({ id: "variant-one", sku: "LINEN-M", size: "M", color: "Olive", priceKobo: "1250000", onHand: 8 }),
        validVariant({ id: "variant-two", sku: "LINEN-L", size: "L", color: "Olive", priceKobo: "1300000", onHand: 3, isActive: false }),
      ];
    },
  };
  testing.render(<VariantsEditor adapter={adapter} product={validProduct()} />);
  await testing.screen.findByRole("heading", { name: "Variants & pricing" });
  const summaries = document.querySelectorAll("[id^='variant-trigger-']");
  assert.equal(summaries.length, 2);
  assert.ok(testing.screen.getByRole("button", { name: "Add variant" }));
  assert.ok(testing.screen.getByText("Size: M"));
  assert.equal(testing.screen.getAllByText("Colour: Olive").length, 2);
  assert.ok(testing.screen.getByText("Price: ₦12,500"));
  assert.ok(testing.screen.getByText("Stock: 8"));
  assert.equal(testing.screen.getAllByText("Inactive").length, 2);
});

test("saved variant details open in a dialog and can be dismissed", async () => {
  const adapter: CatalogueAdapter = { ...unavailableCatalogueAdapter, async listVariants() { return [validVariant()]; } };
  testing.render(<VariantsEditor adapter={adapter} product={validProduct()} />);
  const summary = await findVariantSummary("LINEN-M");
  assert.equal(summary.getAttribute("aria-expanded"), "false");
  assert.equal(summary.tabIndex, 0, "disclosure button is keyboard focusable");
  assert.equal(testing.screen.queryByRole("form", { name: "Edit variant LINEN-M" }), null);

  testing.fireEvent.click(summary);
  assert.equal(summary.getAttribute("aria-expanded"), "true");
  assert.ok(testing.screen.getByRole("dialog", { name: "Edit M · Olive" }));
  assert.ok(testing.screen.getByRole("form", { name: "Edit variant LINEN-M" }));
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Close" }));
  assert.equal(summary.getAttribute("aria-expanded"), "false");
  assert.equal(testing.screen.queryByRole("form", { name: "Edit variant LINEN-M" }), null);
});

test("expanded saved variant edits and saves through the existing adapter contract", async () => {
  const calls: unknown[] = [];
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listVariants() { return [validVariant()]; },
    async updateVariant(id, input) { calls.push([id, input]); return validVariant({ sku: input.sku ?? "LINEN-M", size: input.size ?? "M" }); },
  };
  testing.render(<VariantsEditor adapter={adapter} product={validProduct()} />);
  testing.fireEvent.click(await findVariantSummary("LINEN-M"));
  const form = testing.screen.getByRole("form", { name: "Edit variant LINEN-M" });
  testing.fireEvent.change(testing.within(form).getByLabelText(/^Size/), { target: { value: "L" } });
  testing.fireEvent.submit(form);
  await testing.screen.findByText("Saved");
  assert.deepEqual(calls, [[validVariant().id, { sku: "LINEN-M", size: "L", color: "Olive", colorCode: null, priceKobo: 1250000, isActive: true }]]);
});

test("new variant form can be cancelled and reopened without losing its draft, then submitted", async () => {
  const existing = validVariant({ id: "existing", sku: "EXISTING" });
  let created: ReturnType<typeof validVariant> | undefined;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listVariants() { return [existing]; },
    async createVariant(_productId, input) { created = validVariant({ id: "created", ...input, priceKobo: String(input.priceKobo), onHand: 0 }); return created; },
  };
  testing.render(<VariantsEditor adapter={adapter} product={validProduct()} />);
  testing.fireEvent.click(await testing.screen.findByRole("button", { name: "Add variant" }));
  assert.ok(testing.screen.getByRole("heading", { name: "Add variant" }));
  const addForm = testing.screen.getByRole("form", { name: "Add variant" });
  const sku = testing.within(addForm).getByLabelText(/^SKU/) as HTMLInputElement;
  testing.fireEvent.change(testing.within(addForm).getByLabelText(/^Size/), { target: { value: "S" } });
  testing.fireEvent.change(testing.within(addForm).getByLabelText(/^Colour \*/), { target: { value: "Blue" } });
  assert.equal(sku.value, "LINEN-SET-BLUE-S", "the collapsible create form suggests a normalized product/colour/size SKU");
  testing.fireEvent.change(sku, { target: { value: "NEW-SKU" } });
  testing.fireEvent.change(testing.within(addForm).getByLabelText(/^Colour \*/), { target: { value: "Olive" } });
  assert.equal(sku.value, "NEW-SKU", "manual SKU overrides stay intact while variant details change");
  testing.fireEvent.change(testing.within(addForm).getByLabelText(/^Price \(₦\)/), { target: { value: "30.25" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Cancel" }));
  assert.equal(testing.screen.queryByRole("form", { name: "Add variant" }), null);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Add variant" }));
  const reopenedForm = testing.screen.getByRole("form", { name: "Add variant" });
  assert.equal((testing.within(reopenedForm).getByLabelText(/^SKU/) as HTMLInputElement).value, "NEW-SKU");
  assert.equal((testing.within(reopenedForm).getByLabelText(/^Price \(₦\)/) as HTMLInputElement).value, "30.25");
  testing.fireEvent.submit(reopenedForm);
  await testing.screen.findByText("Variant added. New variants start with no stock.");
  assert.deepEqual(created && { sku: created.sku, size: created.size, color: created.color, priceKobo: created.priceKobo }, { sku: "NEW-SKU", size: "S", color: "Olive", priceKobo: "3025" });
  assert.ok(testing.screen.getByRole("button", { name: "Add variant" }));
  assert.ok(await findVariantSummary("NEW-SKU"));
  await testing.waitFor(() => assert.equal(document.activeElement, testing.screen.getByRole("button", { name: "Add variant" })));
});

test("failed variant creation keeps the entered values available for retry", async () => {
  let saveCalls = 0;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listVariants() { return []; },
    async createVariant() { saveCalls += 1; throw new Error("Temporary variant failure"); },
  };
  testing.render(<VariantsEditor adapter={adapter} product={validProduct()} />);
  const addButton = await testing.screen.findByRole("button", { name: "Add variant" });
  testing.fireEvent.click(addButton);
  const form = testing.screen.getByRole("form", { name: "Add variant" });
  const sku = testing.screen.getByLabelText(/^SKU/) as HTMLInputElement;
  testing.fireEvent.change(sku, { target: { value: "TEST-SKU" } });
  testing.fireEvent.change(document.getElementById("new-variant-size")!, { target: { value: "M" } });
  testing.fireEvent.change(document.getElementById("new-variant-color")!, { target: { value: "Olive" } });
  testing.fireEvent.change(testing.screen.getByLabelText(/^Price \(₦\)/), { target: { value: "25.50" } });
  testing.fireEvent.submit(form);
  assert.equal(saveCalls, 1, "valid creation submits through the adapter");
  const dialog = testing.screen.getByRole("dialog", { name: "Add variant" }) as HTMLDialogElement;
  await testing.within(dialog).findByText("We could not complete that request. Your entered values are still here; try again.");
  assert.equal(sku.value, "TEST-SKU");
  assert.equal((testing.screen.getByLabelText(/^Price \(₦\)/) as HTMLInputElement).value, "25.50");
});

test("Escape cannot close the add dialog while creation is pending and failures stay visible", async () => {
  const creation = deferred<ReturnType<typeof validVariant>>();
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listVariants() { return []; },
    async createVariant() { return creation.promise; },
  };
  testing.render(<VariantsEditor adapter={adapter} product={validProduct()} />);
  testing.fireEvent.click(await testing.screen.findByRole("button", { name: "Add variant" }));
  const dialog = testing.screen.getByRole("dialog", { name: "Add variant" }) as HTMLDialogElement;
  const form = testing.within(dialog).getByRole("form", { name: "Add variant" });
  testing.fireEvent.change(testing.within(dialog).getByLabelText(/^SKU/), { target: { value: "PENDING-SKU" } });
  testing.fireEvent.change(testing.within(dialog).getByLabelText(/^Size/), { target: { value: "M" } });
  testing.fireEvent.change(testing.within(dialog).getByLabelText(/^Colour \*/), { target: { value: "Olive" } });
  testing.fireEvent.change(testing.within(dialog).getByLabelText(/^Price \(₦\)/), { target: { value: "25.50" } });
  testing.fireEvent.submit(form);
  await testing.within(dialog).findByRole("button", { name: "Adding…" });
  testing.fireEvent(dialog, new dom.window.Event("cancel", { cancelable: true }));
  assert.equal(dialog.open, true, "Escape is ignored while the create request is pending");
  await testing.act(async () => {
    creation.reject(new Error("Temporary variant failure"));
    await creation.promise.catch(() => undefined);
  });
  await testing.within(dialog).findByText("We could not complete that request. Your entered values are still here; try again.");
  assert.equal(dialog.open, true);
  assert.equal((testing.within(dialog).getByLabelText(/^SKU/) as HTMLInputElement).value, "PENDING-SKU");
});

test("cancelling add and edit dialogs restores focus to each trigger", async () => {
  const adapter: CatalogueAdapter = { ...unavailableCatalogueAdapter, async listVariants() { return [validVariant()]; } };
  testing.render(<VariantsEditor adapter={adapter} product={validProduct()} />);
  const addTrigger = await testing.screen.findByRole("button", { name: "Add variant" });
  addTrigger.focus();
  testing.fireEvent.click(addTrigger);
  const addDialog = testing.screen.getByRole("dialog", { name: "Add variant" });
  const addSize = testing.within(addDialog).getByLabelText(/^Size/);
  await testing.act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 0)); });
  assert.equal(document.activeElement, addSize, "opening the add dialog moves focus to its Size field");
  testing.fireEvent.click(testing.within(addDialog).getByRole("button", { name: "Cancel" }));
  assert.equal(document.activeElement, addTrigger);
  const editTrigger = await findVariantSummary("LINEN-M");
  editTrigger.focus();
  testing.fireEvent.click(editTrigger);
  const editDialog = testing.screen.getByRole("dialog", { name: "Edit M · Olive" });
  const editSku = testing.within(editDialog).getByLabelText(/^SKU/);
  editSku.focus();
  assert.equal(document.activeElement, editSku, "focus is inside the edit dialog before dismissal");
  testing.fireEvent.click(testing.within(editDialog).getByRole("button", { name: "Close" }));
  assert.equal(document.activeElement, editTrigger);
});

test("invalid variant editing focuses the first invalid field and associates its message", async () => {
  const failedSave = deferred<ReturnType<typeof validVariant>>();
  let saveCalls = 0;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async updateVariant() { saveCalls += 1; return failedSave.promise; },
  };
  testing.render(<VariantRow adapter={adapter} variant={validVariant()} onSaved={() => undefined} />);
  expandVariantRows();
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
  expandVariantRows();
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
  expandVariantRows();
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
  expandVariantRows();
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
  expandVariantRows();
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
  await findVariantSummary("CONFLICT");
  expandVariantRows();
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
  await findVariantSummary("CONFLICT-METADATA");
  expandVariantRows();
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
  await findVariantSummary("REFRESH-FIRST");
  expandVariantRows();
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
  expandVariantRows();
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
