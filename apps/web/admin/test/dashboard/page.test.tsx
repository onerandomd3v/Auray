import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import Page from "../../src/app/(owner)/page";

test("admin renders the owner catalogue dashboard and navigation", () => {
  const markup = renderToStaticMarkup(<Page />);
  assert.match(markup, /Auray Admin/);
  assert.match(markup, /Dashboard/);
  assert.match(markup, /href="\/products"/);
  assert.match(markup, /href="\/categories"/);
  assert.doesNotMatch(markup, /Add product/);
  assert.doesNotMatch(markup, /href="\/products\/new"/);
});
