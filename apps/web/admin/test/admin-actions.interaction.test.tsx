import assert from "node:assert/strict";
import test from "node:test";
import { AdminHomePage } from "../src/catalogue/admin-home";
import { ProductsPage } from "../src/catalogue/products-page";
import { unavailableCatalogueAdapter } from "../src/catalogue/adapter";
import type { CatalogueAdapter } from "../src/catalogue/adapter";
import { BareShell, testing, validCategory, validProduct, validProductPage } from "./interaction-test-setup";

test("dashboard quick action and catalogue rows are clear, full-row links", () => {
  testing.render(<AdminHomePage Shell={BareShell} />);
  assert.equal((testing.screen.getByRole("link", { name: "Add product" }) as HTMLAnchorElement).getAttribute("href"), "/products/new");
  assert.equal((testing.screen.getByRole("link", { name: "Products" }) as HTMLAnchorElement).getAttribute("href"), "/products");
  assert.equal((testing.screen.getByRole("link", { name: "Categories" }) as HTMLAnchorElement).getAttribute("href"), "/categories");
});

test("product actions menu supports keyboard focus, dismissal, restoration and confirmed lifecycle actions", async () => {
  const product = validProduct();
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [validCategory()]; },
    async listProducts() { return validProductPage([product]); },
  };
  testing.render(<ProductsPage adapter={adapter} Shell={BareShell} />);

  const trigger = await testing.screen.findByRole("button", { name: "More actions for Linen Set" });
  assert.ok(testing.screen.getByRole("link", { name: "Edit" }));
  assert.equal(testing.screen.queryByText("/linen-set"), null);

  testing.fireEvent.click(trigger);
  const menu = testing.screen.getByRole("menu", { name: "More actions for Linen Set" });
  const manageVariants = testing.within(menu).getByRole("menuitem", { name: "Manage variants" });
  const publish = testing.within(menu).getByRole("menuitem", { name: "Publish" });
  assert.equal(document.activeElement, manageVariants);
  assert.equal((manageVariants as HTMLAnchorElement).getAttribute("href"), `/products/${product.id}#variants`);

  testing.fireEvent.keyDown(manageVariants, { key: "ArrowDown" });
  assert.equal(document.activeElement, publish);
  testing.fireEvent.keyDown(publish, { key: "Home" });
  assert.equal(document.activeElement, manageVariants);
  testing.fireEvent.keyDown(manageVariants, { key: "End" });
  assert.equal(document.activeElement, publish);
  testing.fireEvent.keyDown(publish, { key: "Escape" });
  await testing.waitFor(() => assert.equal(testing.screen.queryByRole("menu"), null));
  assert.equal(document.activeElement, trigger);

  testing.fireEvent.click(trigger);
  testing.fireEvent.click(await testing.screen.findByRole("menuitem", { name: "Publish" }));
  assert.ok(testing.screen.getByRole("dialog", { name: "Publish Linen Set?" }));
});

test("long product and category names remain in the stacked row content", async () => {
  const longProduct = validProduct({ name: "Tailored " + "Evening Gown ".repeat(12) });
  const longCategory = validCategory({ name: "Made to order " + "occasion wear ".repeat(10) });
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [longCategory]; },
    async listProducts() { return validProductPage([longProduct]); },
  };
  testing.render(<ProductsPage adapter={adapter} Shell={BareShell} />);

  const name = await testing.screen.findByRole("link", { name: /Tailored Evening Gown/ });
  assert.ok(name.className.includes("break-words"));
  assert.ok(name.className.includes("overflow-wrap:anywhere"));
  assert.ok(name.closest("tr")?.textContent?.includes(longCategory.name));
});
