import assert from "node:assert/strict";
import test from "node:test";
import { FilterSelect } from "../../src/components/filter-select";
import { testing } from "../support/interaction-test-setup";

test("filter options without a mobile icon remain visible and selectable on a narrow screen", async () => {
  Object.defineProperty(window, "innerWidth", { value: 375, configurable: true });
  let selected = "all";
  testing.render(<FilterSelect id="category-filter" label="Category" value={selected} options={[
    { value: "all", label: "All categories" },
    { value: "men", label: "Men's Wear" },
  ]} onChange={(value) => { selected = value; }} />);

  testing.fireEvent.click(testing.screen.getByRole("combobox", { name: "Category" }));
  const options = testing.screen.getAllByRole("option");
  assert.equal(options.length, 2);
  assert.equal(options[0]?.parentElement?.className.includes("max-sm:hidden"), false);
  testing.fireEvent.click(testing.screen.getByRole("option", { name: "Men's Wear" }));
  assert.equal(selected, "men");
});
