import assert from "node:assert/strict";
import test from "node:test";
import { AdminHomePage } from "../src/catalogue/admin-home";
import { ProductsPage } from "../src/catalogue/products-page";
import { unavailableCatalogueAdapter } from "../src/catalogue/adapter";
import type { CatalogueAdapter } from "../src/catalogue/adapter";
import { ActionMenu } from "../src/components/action-menu";
import { BareShell, testing, validCategory, validSubcategory, validProduct, validProductPage } from "./interaction-test-setup";

test("dashboard quick actions stay available while analytics load", (context) => {
  context.mock.method(globalThis, "fetch", () => new Promise<Response>(() => {}));
  testing.render(<AdminHomePage Shell={BareShell} />);
  assert.equal((testing.screen.getByRole("link", { name: "Add product" }) as HTMLAnchorElement).getAttribute("href"), "/products/new");
  assert.equal((testing.screen.getByRole("link", { name: "Products" }) as HTMLAnchorElement).getAttribute("href"), "/products");
  assert.equal((testing.screen.getByRole("link", { name: "Categories" }) as HTMLAnchorElement).getAttribute("href"), "/categories");
});

test("product actions menu supports keyboard focus, dismissal, restoration and confirmed actions", async () => {
  const originalMatchMedia = window.matchMedia;
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: true, media: "(max-width: 767px)", onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true }) });
  const product = validProduct({ status: "published" });
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [validCategory(), validSubcategory()]; },
    async listProducts() { return validProductPage([product]); },
  };
  testing.render(<ProductsPage adapter={adapter} Shell={BareShell} />);

  const mobileList = await testing.screen.findByTestId("mobile-product-list");
  const trigger = testing.within(mobileList).getByRole("button", { name: "More actions for Linen Set" });
  assert.equal(testing.within(mobileList).queryByRole("link", { name: "Edit Linen Set" }), null);
  assert.equal(testing.screen.queryByText("/linen-set"), null);

  testing.fireEvent.click(trigger);
  const actionDialog = testing.within(mobileList).getByRole("dialog", { name: "More actions for Linen Set" });
  const menu = testing.within(actionDialog).getByRole("menu", { name: "More actions for Linen Set" });
  const edit = testing.within(menu).getByRole("menuitem", { name: "Edit product" });
  const archive = testing.within(menu).getByRole("menuitem", { name: "Archive product" });
  const remove = testing.within(menu).getByRole("menuitem", { name: "Delete product" });
  const closeActions = testing.within(actionDialog).getByRole("button", { name: "Close actions" });
  assert.equal(document.activeElement, edit);
  assert.equal((edit as HTMLAnchorElement).getAttribute("href"), `/products/${product.id}`);

  testing.fireEvent.keyDown(edit, { key: "Tab" });
  assert.equal(document.activeElement, archive, "Tab from the initially focused action advances inside the mobile dialog");
  testing.fireEvent.keyDown(archive, { key: "Tab", shiftKey: true });
  assert.equal(document.activeElement, edit, "Shift+Tab returns to the previous action");

  testing.fireEvent.keyDown(edit, { key: "ArrowDown" });
  assert.equal(document.activeElement, archive);
  testing.fireEvent.keyDown(archive, { key: "End" });
  assert.equal(document.activeElement, remove);
  testing.fireEvent.keyDown(remove, { key: "Tab" });
  assert.equal(document.activeElement, closeActions, "Tab stays inside the mobile actions dialog");
  testing.fireEvent.keyDown(closeActions, { key: "Tab", shiftKey: true });
  assert.equal(document.activeElement, remove, "Shift+Tab wraps to the last action");
  testing.fireEvent.keyDown(remove, { key: "Escape" });
  await testing.waitFor(() => assert.equal(testing.screen.queryByRole("menu"), null));
  assert.equal(document.activeElement, trigger);

  testing.fireEvent.click(trigger);
  const reopenedDialog = testing.within(mobileList).getByRole("dialog", { name: "More actions for Linen Set" });
  testing.fireEvent.click(testing.within(reopenedDialog).getByRole("menuitem", { name: "Archive product" }));
  assert.ok(testing.screen.getByRole("dialog", { name: "Archive Linen Set?" }));
  Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia });
});

test("desktop action menus focus their visible menu instead of the hidden mobile sheet", async () => {
  const originalMatchMedia = window.matchMedia;
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, media: "(max-width: 767px)", onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true }) });
  testing.render(<ActionMenu label="Category actions" mobileSheet items={[{ label: "Edit category", href: "/categories/one" }]} />);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Category actions" }));
  const desktopMenu = testing.screen.getAllByRole("menu", { name: "Category actions" }).find((menu) => menu.className.includes("max-md:hidden"));
  assert.ok(desktopMenu);
  assert.equal(document.activeElement, testing.within(desktopMenu).getByRole("menuitem", { name: "Edit category" }));
  Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia });
});

test("deleting a product from a later page refreshes the first page", async () => {
  const first = validProduct({ id: "21000000-0000-4000-8000-000000000001", name: "First page product" });
  const last = validProduct({ id: "21000000-0000-4000-8000-000000000002", name: "Last page product" });
  const requests: Array<{ cursor?: string }> = [];
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [validCategory(), validSubcategory()]; },
    async listProducts(query) {
      requests.push({ cursor: query.cursor });
      return query.cursor
        ? { data: [last], meta: { nextCursor: null } }
        : { data: [first], meta: { nextCursor: "page-two" } };
    },
    async deleteProduct() {},
  };
  testing.render(<ProductsPage adapter={adapter} Shell={BareShell} />);
  await testing.screen.findByTestId("mobile-product-list");
  await testing.screen.findByRole("link", { name: "View First page product" });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Next" }));
  await testing.screen.findByRole("link", { name: "View Last page product" });
  const lastPageList = await testing.screen.findByTestId("mobile-product-list");
  testing.fireEvent.click(testing.within(lastPageList).getByRole("button", { name: "More actions for Last page product" }));
  const actionsDialog = testing.within(lastPageList).getByRole("dialog", { name: "More actions for Last page product" });
  testing.fireEvent.click(testing.within(actionsDialog).getByRole("menuitem", { name: "Delete product" }));
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Delete product" }));
  await testing.screen.findByRole("link", { name: "View First page product" });
  assert.equal(requests.at(-1)?.cursor, undefined);
});

test("catalogue category and status filters use the styled accessible option menu", async () => {
  const originalWidth = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
  const category = validCategory();
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [category]; },
    async listProducts() { return validProductPage([validProduct()]); },
  };
  testing.render(<ProductsPage adapter={adapter} Shell={BareShell} />);

  const categoryFilter = await testing.screen.findByRole("combobox", { name: "Category" });
  testing.fireEvent.click(categoryFilter);
  const categoryDialog = testing.screen.getByRole("dialog", { name: "Category" });
  const categoryMenu = testing.within(categoryDialog).getByRole("listbox", { name: "Category" });
  await testing.waitFor(() => {
    const activeId = categoryFilter.getAttribute("aria-activedescendant");
    assert.ok(activeId);
    assert.equal(categoryDialog.querySelector(`#${activeId}`)?.getAttribute("role"), "option");
  });
  assert.ok(categoryDialog.className.includes("bg-surface-raised"));
  testing.fireEvent.click(testing.within(categoryMenu).getByRole("option", { name: category.name }));
  assert.equal(categoryFilter.textContent?.includes(category.name), true);

  const statusFilter = testing.screen.getByRole("combobox", { name: "Status" });
  testing.fireEvent.click(statusFilter);
  const statusDialog = testing.screen.getByRole("dialog", { name: "Status" });
  const statusMenu = testing.within(statusDialog).getByRole("listbox", { name: "Status" });
  assert.ok(testing.within(statusMenu).getByRole("option", { name: "All statuses" }));
  const archivedOption = testing.within(statusMenu).getByRole("option", { name: "Archived" }) as HTMLElement;
  const closeStatus = testing.within(statusDialog).getByRole("button", { name: "Close Status options" });
  await testing.waitFor(() => assert.equal(document.activeElement, closeStatus));
  archivedOption.focus();
  testing.fireEvent.keyDown(archivedOption, { key: "Tab" });
  assert.equal(document.activeElement, closeStatus, "Tab stays inside the mobile filter sheet");
  testing.fireEvent.keyDown(closeStatus, { key: "Tab", shiftKey: true });
  assert.equal(document.activeElement, archivedOption, "Shift+Tab wraps to the final filter option");
  Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
});

test("product rows show the thumbnail when available and an uppercase initial otherwise", async () => {
  const productWithImage = validProduct({ id: "20000000-0000-4000-8000-000000000002", name: "Agbada", thumbnailUrl: "https://media.example.test/agbada.webp" });
  const productWithoutImage = validProduct({ id: "20000000-0000-4000-8000-000000000003", name: "Linen Set" });
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [validCategory(), validSubcategory()]; },
    async listProducts() { return validProductPage([productWithImage, productWithoutImage]); },
  };
  testing.render(<ProductsPage adapter={adapter} Shell={BareShell} />);

  const mobileList = await testing.screen.findByTestId("mobile-product-list");
  assert.ok(mobileList.className.includes("md:hidden"));
  assert.ok(!mobileList.className.includes("bg-surface-raised"));
  const imageLink = testing.within(mobileList).getByRole("link", { name: "View Agbada" });
  assert.equal(imageLink.querySelector("img")?.getAttribute("src"), productWithImage.thumbnailUrl);
  const fallbackLink = testing.within(mobileList).getByRole("link", { name: "View Linen Set" });
  assert.equal(fallbackLink.textContent, "L");
  assert.ok(testing.within(mobileList).getByRole("link", { name: "Linen Set" }));
});

test("long product and category names remain in the stacked row content", async () => {
  const longProduct = validProduct({ name: "Tailored " + "Evening Gown ".repeat(12) });
  const longCategory = validCategory({ name: "Made to order " + "occasion wear ".repeat(10) });
  const longSubcategory = validSubcategory({ id: longProduct.categoryId, parentId: longCategory.id });
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [longCategory, longSubcategory]; },
    async listProducts() { return validProductPage([longProduct]); },
  };
  testing.render(<ProductsPage adapter={adapter} Shell={BareShell} />);

  const mobileList = await testing.screen.findByTestId("mobile-product-list");
  const name = testing.within(mobileList).getAllByRole("link").find((link) => link.textContent === longProduct.name);
  assert.ok(name);
  assert.ok(name.className.includes("break-words"));
  assert.ok(name.className.includes("overflow-wrap:anywhere"));
  assert.ok(name.closest("li")?.textContent?.includes(longCategory.name));
});
