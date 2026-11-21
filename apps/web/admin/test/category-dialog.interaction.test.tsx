import assert from "node:assert/strict";
import test from "node:test";
import { useState } from "react";
import type { CatalogueAdapter } from "../src/catalogue/adapter";
import { unavailableCatalogueAdapter, getCatalogueAdapter } from "../src/catalogue/adapter";
import { CategoryDialog } from "../src/catalogue/categories-page";
import { AdminShellView } from "../src/components/admin-shell";
import { mockCatalogueAdapter } from "../src/catalogue/mock-adapter";
import type { Category } from "../src/catalogue/types";
import { AdapterHarness, dom, fillRequiredFields, renderDialog, testing, validCategory } from "./interaction-test-setup";

function CategoryDialogLauncher() {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={() => setOpen(true)}>Open category</button>
    <CategoryDialog open={open} category={null} categories={[]} adapter={unavailableCatalogueAdapter} onClose={() => setOpen(false)} onSaved={() => undefined} />
  </>;
}
test("category form opens focused and sends Escape through its close handler", async () => {
  let closed = false;
  renderDialog(unavailableCatalogueAdapter, () => { closed = true; });

  const name = testing.screen.getByLabelText(/^Name/);
  await testing.waitFor(() => assert.equal(document.activeElement, name));
  const dialog = testing.screen.getByRole("dialog");
  testing.fireEvent(dialog, new Event("cancel", { bubbles: false, cancelable: true }));
  assert.equal(closed, true);
});

test("category dialog restores focus to its opener when closed", async () => {
  testing.render(<CategoryDialogLauncher />);
  const opener = testing.screen.getByRole("button", { name: "Open category" });
  opener.focus();
  testing.fireEvent.click(opener);
  const dialog = testing.screen.getByRole("dialog");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(document.activeElement, testing.screen.getByLabelText(/^Name/));

  testing.fireEvent(dialog, new Event("cancel", { bubbles: false, cancelable: true }));
  assert.equal(document.activeElement, opener);
  assert.equal((dialog as HTMLDialogElement).open, false);
});

test("invalid category submission focuses the first field that needs correction", async () => {
  renderDialog(unavailableCatalogueAdapter);
  testing.fireEvent.submit(testing.screen.getByRole("button", { name: "Save category" }).closest("form")!);
  await testing.waitFor(() => assert.equal(document.activeElement, testing.screen.getByLabelText(/^Name/)));
  assert.equal(testing.screen.getByLabelText(/^Name/).getAttribute("aria-invalid"), "true");
});

test("failed category save keeps the entered values for correction and retry", async () => {
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async createCategory() { throw new Error("Temporary save failure"); },
  };
  renderDialog(adapter);
  fillRequiredFields();
  testing.fireEvent.submit(testing.screen.getByRole("button", { name: "Save category" }).closest("form")!);

  await testing.screen.findByText("We could not complete that request. Your entered values are still here; try again.");
  assert.equal((testing.screen.getByLabelText(/^Name/) as HTMLInputElement).value, "Linen Set");
  assert.equal((testing.screen.getByLabelText(/^Slug/) as HTMLInputElement).value, "linen-set");
  assert.equal((testing.screen.getByRole("dialog") as HTMLDialogElement).open, true);
});

test("category save lock rejects a duplicate submit while the adapter request is pending", async () => {
  let calls = 0;
  let resolveSave!: (category: Category) => void;
  const saveResult = new Promise<Category>((resolve) => { resolveSave = resolve; });
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async createCategory() { calls += 1; return saveResult; },
  };
  let saved: Category | undefined;
  renderDialog(adapter, () => undefined, (category) => { saved = category; });
  fillRequiredFields();
  const form = testing.screen.getByRole("button", { name: "Save category" }).closest("form")!;
  testing.fireEvent.submit(form);
  testing.fireEvent.submit(form);
  assert.equal(calls, 1);

  resolveSave(validCategory());
  await testing.waitFor(() => assert.equal(saved?.slug, "linen-set"));
});

test("adapter hook surfaces initialization failure and retries the real loader", async () => {
  let attempts = 0;
  const loadAdapter = async () => {
    attempts += 1;
    if (attempts === 1) throw new Error("Temporary import failure");
    return unavailableCatalogueAdapter;
  };
  testing.render(<AdapterHarness loadAdapter={loadAdapter} />);
  await testing.screen.findByRole("alert");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Retry adapter" }));
  await testing.screen.findByText("Catalogue adapter ready");
  assert.equal(attempts, 2);
});

test("development adapter loader initializes the actual mock adapter", async () => {
  const previous = process.env.NODE_ENV;
  const previousMode = process.env.NEXT_PUBLIC_ADMIN_DATA_MODE;
  Object.defineProperty(process.env, "NODE_ENV", { value: "development", configurable: true, enumerable: true, writable: true });
  process.env.NEXT_PUBLIC_ADMIN_DATA_MODE = "mock";
  try {
    assert.equal(await getCatalogueAdapter(), mockCatalogueAdapter);
  } finally {
    if (previous === undefined) Reflect.deleteProperty(process.env, "NODE_ENV");
    else Object.defineProperty(process.env, "NODE_ENV", { value: previous, configurable: true, enumerable: true, writable: true });
    if (previousMode === undefined) delete process.env.NEXT_PUBLIC_ADMIN_DATA_MODE;
    else process.env.NEXT_PUBLIC_ADMIN_DATA_MODE = previousMode;
  }
});

test("mobile navigation opens to its first link, follows DOM tab order and restores focus on Escape", async () => {
  testing.render(<AdminShellView pathname="/" ><p>Page content</p></AdminShellView>);
  const trigger = testing.screen.getByRole("button", { name: "Open navigation menu" });
  trigger.focus();
  testing.fireEvent.click(trigger);

  const mobileMenu = testing.within(document.getElementById("mobile-menu")!);
  const dashboard = mobileMenu.getByRole("link", { name: "Dashboard" });
  const products = mobileMenu.getByRole("link", { name: "Products" });
  await testing.waitFor(() => assert.equal(document.activeElement, dashboard));
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  assert.equal(trigger.getAttribute("aria-controls"), "mobile-menu");
  assert.equal(Boolean(dashboard.compareDocumentPosition(products) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING), true);

  testing.fireEvent.keyDown(dashboard, { key: "Escape" });
  await testing.waitFor(() => assert.equal(document.activeElement, trigger));
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
});
