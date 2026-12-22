import assert from "node:assert/strict";
import test from "node:test";
import { CategoriesPage, PrimaryCategoryPage } from "../../src/catalogue/categories-page";
import { unavailableCatalogueAdapter } from "../../src/catalogue/adapter";
import type { CatalogueAdapter } from "../../src/catalogue/adapter";
import { BareShell, testing, validCategory, validSubcategory } from "../support/interaction-test-setup";

test("category search shows a matching subcategory with a path to manage it", async () => {
  const primary = validCategory({ name: "Clothing", slug: "clothing" });
  const subcategory = validSubcategory({ name: "Linen", slug: "linen", parentId: primary.id, isActive: false });
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [primary, subcategory]; },
  };
  testing.render(<CategoriesPage adapter={adapter} Shell={BareShell} />);
  const search = await testing.screen.findByLabelText("Search");
  testing.fireEvent.change(search, { target: { value: "Linen" } });
  const childLink = await testing.screen.findByRole("link", { name: "Linen" });
  assert.equal(childLink.getAttribute("href"), `/categories/${primary.id}`, "a matching child opens its parent page, where it can be managed");
  assert.equal(testing.screen.getByRole("link", { name: "Clothing" }).textContent, "Clothing");
});

test("existing deeper categories remain manageable without offering another nested create action", async () => {
  const primary = validCategory({ id: "10000000-0000-4000-8000-000000000011", name: "Clothing", slug: "clothing" });
  const child = validSubcategory({ id: "10000000-0000-4000-8000-000000000012", name: "Shirts", slug: "shirts", parentId: primary.id });
  const legacyGrandchild = validSubcategory({ id: "10000000-0000-4000-8000-000000000013", name: "Formal shirts", slug: "formal-shirts", parentId: child.id });
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listCategories() { return [primary, child, legacyGrandchild]; },
    async listSubcategories(id) { return id === child.id ? [{ ...legacyGrandchild, productCount: 0 }] : [{ ...child, productCount: 0 }]; },
  };
  testing.render(<PrimaryCategoryPage primaryCategoryId={child.id} adapter={adapter} Shell={BareShell} />);
  await testing.screen.findByText("Formal shirts");
  assert.ok(testing.screen.getAllByText("Subcategory").length >= 1);
  assert.equal(testing.screen.queryByRole("button", { name: "Add subcategory" }), null);
  assert.ok(testing.screen.getByRole("button", { name: "More actions for Formal shirts" }));
});
