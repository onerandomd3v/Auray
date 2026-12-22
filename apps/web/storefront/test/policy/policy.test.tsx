import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PolicyDocument } from "../../src/components/policy/policy-document";
import { policyOutline, PolicyText } from "../../src/components/policy/policy-text";
import { ApiError } from "../../src/lib/api/errors";
import { createMockApi } from "../support/mock-api/api";
import type { Policy, StorefrontApi } from "../../src/lib/api/types";
import { formatPublishedDate, loadCurrentPolicy } from "../../src/lib/policy/load";

const base = createMockApi({ resolveImage: (key) => `/test-media/${key}.webp`, randomToken: () => "t".repeat(64) });
const withPolicy = (getCurrentPolicy: StorefrontApi["getCurrentPolicy"]): StorefrontApi => ({ ...base, getCurrentPolicy });

const v2: Policy = {
  versionId: "00000000-0000-4000-8000-0000000000bb",
  version: 2,
  publishedAt: "2026-11-18T23:30:00Z",
  content: "# Business Policies\n\n## Orders\n\nUpdated order terms.\n\n## Returns and exchanges\n\n- Within **7 days**\n- Unworn, with tags",
};

test("the active published policy loads, and a new publication replaces it", async () => {
  const first = await loadCurrentPolicy(base);
  assert.equal(first.status, "published");
  assert.ok(first.status === "published" && first.policy.version === 1);

  const next = await loadCurrentPolicy(withPolicy(async () => v2));
  assert.ok(next.status === "published" && next.policy.version === 2);
  const html = renderToStaticMarkup(<PolicyDocument load={next} />);
  assert.match(html, /Version 2/);
  assert.match(html, /<time dateTime="2026-11-18T23:30:00Z">19 November 2026<\/time>/, "date shown in Lagos time");
  assert.match(html, /Updated order terms\./);
  assert.doesNotMatch(html, /synthetic placeholder/, "no text from the previous version");
});

test("no published policy and an unavailable API each get their own honest state", async () => {
  const none = await loadCurrentPolicy(withPolicy(async () => Promise.reject(new ApiError({ status: 404, code: "NOT_FOUND", message: "Not found" }))));
  assert.deepEqual(none, { status: "none" });
  const noneHtml = renderToStaticMarkup(<PolicyDocument load={none} />);
  assert.match(noneHtml, /<h1[^>]*>Our Business Policies are on their way<\/h1>/);
  assert.match(noneHtml, /href="\/support"/);

  const empty = await loadCurrentPolicy(withPolicy(async () => ({ ...v2, content: "   " })));
  assert.deepEqual(empty, { status: "none" });

  const down = await loadCurrentPolicy(withPolicy(async () => Promise.reject(new ApiError({ status: 503, code: "SERVICE_UNAVAILABLE", message: "down" }))));
  assert.deepEqual(down, { status: "unavailable" });
  const downHtml = renderToStaticMarkup(<PolicyDocument load={down} />);
  assert.match(downHtml, /<h1[^>]*>Business Policies<\/h1>/);
  assert.match(downHtml, /role="alert"/);
  assert.match(downHtml, /Try again/);

  const network = await loadCurrentPolicy(withPolicy(async () => Promise.reject(new TypeError("fetch failed"))));
  assert.deepEqual(network, { status: "unavailable" });
});

test("policy text renders as elements only, with linkable headings and a contents list", () => {
  const hostile = "## Orders\n\n<script>alert(1)</script> and <img src=x onerror=alert(2)>\n\n## Orders\n\n1. First\n2. Second";
  const html = renderToStaticMarkup(<PolicyText content={hostile} size="page" />);
  assert.doesNotMatch(html, /<script|<img/i, "markup in policy text is escaped, never injected");
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /<h3 id="policy-orders"/);
  assert.match(html, /<h3 id="policy-orders-2"/, "duplicate headings get unique ids");
  assert.match(html, /<ol class="[^"]*list-decimal/);
  assert.deepEqual(
    policyOutline(hostile).map((h) => h.id),
    ["policy-orders", "policy-orders-2"],
  );

  const page = renderToStaticMarkup(<PolicyDocument load={{ status: "published", policy: v2 }} />);
  assert.match(page, /<nav aria-label="On this page"/);
  assert.match(page, /href="#policy-returns-and-exchanges"/);
  assert.match(page, /<strong[^>]*>7 days<\/strong>/);
  // The checkout panel uses the compact size and no ids (they belong to the policies page).
  assert.doesNotMatch(renderToStaticMarkup(<PolicyText content={v2.content} />), /id="policy-/);
  assert.equal(formatPublishedDate("not a date"), "");
});
