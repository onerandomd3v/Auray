import assert from "node:assert/strict";
import test from "node:test";
import { CountrySelector, SubdivisionSelector } from "../src/components/checkout/geographic-selectors";
import { DetailsForm } from "../src/components/checkout/details-form";
import { EMPTY_DETAILS } from "../src/lib/checkout/details";
import { setupDom, settle, testing } from "./dom-setup";

setupDom("http://localhost:3000/");

test("country selector searches by name, supports keyboard selection and returns ISO alpha-2 codes", () => {
  const selected: string[] = [];
  testing.render(<CountrySelector code="NG" disabled={false} onChange={(code) => selected.push(code)} />);
  const input = testing.screen.getByRole("combobox", { name: "Country" }) as HTMLInputElement;
  assert.equal(input.getAttribute("aria-autocomplete"), "list");
  testing.fireEvent.change(input, { target: { value: "Iceland" } });
  assert.ok(selected.includes("IS"));
  testing.fireEvent.keyDown(input, { key: "ArrowDown" });
  testing.fireEvent.keyDown(input, { key: "Enter" });
  assert.equal(selected.at(-1), "IS");
});

test("subdivision selector loads only the chosen country's data and retains manual entry when data is absent", async () => {
  const previousFetch = globalThis.fetch;
  const seen: string[] = [];
  globalThis.fetch = async (input) => {
    const path = String(input);
    seen.push(path);
    if (path.endsWith("/NG")) return Response.json({ hasSubdivisions: true, subdivisions: [{ code: "NG-LA", name: "Lagos", parent: "NG", countryCode: "NG" }] });
    return Response.json({ hasSubdivisions: false, subdivisions: [] });
  };
  try {
    const chosen: string[] = [];
    const view = testing.render(<SubdivisionSelector country="NG" value="" disabled={false} onChange={(value) => chosen.push(value)} />);
    const region = testing.screen.getByRole("combobox", { name: "State or region" }) as HTMLInputElement;
    testing.fireEvent.focus(region);
    await testing.screen.findByRole("option");
    assert.equal(region.required, true);
    testing.fireEvent.change(region, { target: { value: "Lag" } });
    testing.fireEvent.keyDown(region, { key: "ArrowDown" });
    testing.fireEvent.keyDown(region, { key: "Enter" });
    assert.equal(chosen.at(-1), "Lagos");
    assert.deepEqual(seen, ["/api/geography/NG"]);

    view.rerender(<SubdivisionSelector country="AQ" value="" disabled={false} onChange={(value) => chosen.push(value)} />);
    await settle();
    assert.equal(region.required, false, "countries without subdivisions do not require an empty region value");
    testing.fireEvent.change(region, { target: { value: "Local administrative area" } });
    assert.equal(chosen.at(-1), "Local administrative area", "manual entry remains available without standardized options");
    assert.deepEqual(seen, ["/api/geography/NG", "/api/geography/AQ"]);
  } finally {
    globalThis.fetch = previousFetch;
    testing.cleanup();
  }
});

test("changing country clears the previously selected subdivision", () => {
  const changes: Array<[string, string]> = [];
  testing.render(<DetailsForm draft={{ ...EMPTY_DETAILS, country: "NG", state: "Lagos" }} errors={{}} showSummary={false} disabled={false}
    onChange={(field, value) => changes.push([field, value])} onSameWhatsappChange={() => {}} onPhoneRegionChange={() => {}} onSubmit={() => false} />);
  const country = testing.screen.getByRole("combobox", { name: "Country" });
  testing.fireEvent.change(country, { target: { value: "Iceland" } });
  assert.deepEqual(changes.slice(0, 2), [["country", "IS"], ["state", ""]]);
  testing.cleanup();
});
