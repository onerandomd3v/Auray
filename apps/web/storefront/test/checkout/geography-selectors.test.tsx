import assert from "node:assert/strict";
import test from "node:test";
import { useState } from "react";
import { CountrySelector, SubdivisionSelector } from "../../src/components/checkout/geographic-selectors";
import { DetailsForm } from "../../src/components/checkout/details-form";
import { EMPTY_DETAILS } from "../../src/lib/checkout/details";
import { setupDom, settle, testing } from "../support/dom-setup";

setupDom("http://localhost:3000/");

test("country selector searches by name, supports keyboard selection and returns ISO alpha-2 codes", () => {
  const selected: string[] = [];
  testing.render(<CountrySelector code="NG" disabled={false} onChange={(code) => selected.push(code)} />);
  const input = testing.screen.getByRole("combobox", { name: "Country" }) as HTMLInputElement;
  assert.equal(input.getAttribute("aria-autocomplete"), "list");
  testing.fireEvent.change(input, { target: { value: "Iceland" } });
  assert.deepEqual(selected, [], "typing a matching code or name only filters options");
  testing.fireEvent.keyDown(input, { key: "ArrowDown" });
  testing.fireEvent.keyDown(input, { key: "Enter" });
  assert.deepEqual(selected, ["IS"]);
  testing.cleanup();
});

test("typing a country name character by character preserves the selected country until selection", () => {
  function ControlledCountry() {
    const [code, setCode] = useState("NG");
    return <><CountrySelector code={code} disabled={false} onChange={setCode} /><output data-testid="selected-country">{code}</output></>;
  }

  testing.render(<ControlledCountry />);
  const input = testing.screen.getByRole("combobox", { name: "Country" }) as HTMLInputElement;
  testing.fireEvent.change(input, { target: { value: "" } });
  for (const character of "Niger") {
    testing.fireEvent.change(input, { target: { value: input.value + character } });
    assert.equal(testing.screen.getByTestId("selected-country").textContent, "NG");
  }
  testing.fireEvent.keyDown(input, { key: "ArrowDown" });
  testing.fireEvent.keyDown(input, { key: "ArrowDown" });
  testing.fireEvent.keyDown(input, { key: "Enter" });
  assert.equal(testing.screen.getByTestId("selected-country").textContent, "NE");
  testing.cleanup();
});

test("country search finds the canonical option when country-name words are entered in another order", () => {
  const selected: string[] = [];
  testing.render(<CountrySelector code="NG" disabled={false} onChange={(code) => selected.push(code)} />);
  const input = testing.screen.getByRole("combobox", { name: "Country" }) as HTMLInputElement;
  testing.fireEvent.change(input, { target: { value: "U.S. Virgin Islands" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Virgin Islands (U.S.)" }));
  assert.deepEqual(selected, ["VI"]);
  testing.cleanup();
});

test("geographic selector controls describe their hints and validation errors", () => {
  testing.render(<>
    <CountrySelector code="NG" disabled={false} error="Choose a country" onChange={() => {}} />
    <SubdivisionSelector country="NG" value="" disabled={false} error="Choose a state" onChange={() => {}} />
  </>);
  const country = testing.screen.getByRole("combobox", { name: "Country" });
  const region = testing.screen.getByRole("combobox", { name: "State or region" });
  assert.equal(country.getAttribute("aria-describedby"), "checkout-country-error");
  assert.equal(region.getAttribute("aria-describedby"), "checkout-state-hint checkout-state-error");
  testing.cleanup();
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
  testing.fireEvent.keyDown(country, { key: "ArrowDown" });
  testing.fireEvent.keyDown(country, { key: "Enter" });
  assert.deepEqual(changes.slice(0, 2), [["country", "IS"], ["state", ""]]);
  testing.cleanup();
});
