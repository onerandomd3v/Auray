import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PolicyDocument } from "../../src/components/policy/policy-document";
import { PublishedPolicyDocument } from "../../src/components/policy/published-policy-document";
import { policyOutline, PolicyText } from "../../src/components/policy/policy-text";
import { ReviewStep } from "../../src/components/checkout/review-step";
import { EMPTY_DETAILS } from "../../src/lib/checkout/details";
import { ApiError } from "../../src/lib/api/errors";
import { POLICY_DOCUMENTS } from "../../src/lib/policy/bundle";
import { createMockApi } from "../support/mock-api/api";
import type { Policy, StorefrontApi } from "../../src/lib/api/types";
import { formatPublishedDate, loadCurrentPolicy } from "../../src/lib/policy/load";

const base = createMockApi({ resolveImage: (key) => `/test-media/${key}.webp`, randomToken: () => "t".repeat(64) });
const withPolicy = (getCurrentPolicy: StorefrontApi["getCurrentPolicy"]): StorefrontApi => ({ ...base, getCurrentPolicy });
const bundle = JSON.stringify({
  format: "auray-policy-bundle/v1",
  documents: POLICY_DOCUMENTS.map(({ slug, title }) => ({ slug, content: `# ${title}\n\nApproved copy for ${slug}.` })),
});
const v2: Policy = {
  versionId: "00000000-0000-4000-8000-0000000000bb",
  version: 2,
  publishedAt: "2026-11-18T23:30:00Z",
  content: bundle,
};

test("the directory links to all five sections from the active database bundle", async () => {
  const next = await loadCurrentPolicy(withPolicy(async () => v2));
  assert.ok(next.status === "published" && next.policy.version === 2);
  const html = renderToStaticMarkup(<PolicyDocument load={next} />);
  assert.match(html, /Legal and Policies/);
  for (const document of POLICY_DOCUMENTS) {
    assert.match(html, new RegExp(`href="/policies/${document.slug}"`));
    assert.match(html, new RegExp(document.title));
    assert.match(html, new RegExp(document.description));
  }
  assert.match(html, /Active version 2/);
  assert.match(html, /<time dateTime="2026-11-18T23:30:00Z">19 November 2026<\/time>/, "date shown in Lagos time");
});

test("unpublished, unavailable and provisional single-document data never become policy copy", async () => {
  const none = await loadCurrentPolicy(withPolicy(async () => Promise.reject(new ApiError({ status: 404, code: "NOT_FOUND", message: "Not found" }))));
  assert.deepEqual(none, { status: "none" });
  const noneHtml = renderToStaticMarkup(<PolicyDocument load={none} />);
  assert.match(noneHtml, /Policies are not available yet/);
  assert.match(noneHtml, /href="\/policies\/privacy"/);

  const empty = await loadCurrentPolicy(withPolicy(async () => ({ ...v2, content: "   " })));
  assert.deepEqual(empty, { status: "unavailable" });
  const malformedBundle = await loadCurrentPolicy(withPolicy(async () => ({ ...v2, content: JSON.stringify({ format: "auray-policy-bundle/v1", documents: [] }) })));
  assert.deepEqual(malformedBundle, { status: "unavailable" });
  const down = await loadCurrentPolicy(withPolicy(async () => Promise.reject(new ApiError({ status: 503, code: "SERVICE_UNAVAILABLE", message: "down" }))));
  assert.deepEqual(down, { status: "unavailable" });
  assert.match(renderToStaticMarkup(<PolicyDocument load={down} />), /Try again/);

  const legacy: Policy = { ...v2, content: "# Legacy wording\n\nHistorical text." };
  const legacyPage = renderToStaticMarkup(<PublishedPolicyDocument load={{ status: "published", policy: legacy }} slug="privacy" store={null} />);
  assert.match(legacyPage, /not in the active policy bundle/);
  assert.doesNotMatch(legacyPage, /Historical text/);
});

test("individual policy pages use only their active bundle section and live store details", () => {
  const store = { storeName: "Auray", supportEmail: "owner@example.test", supportPhone: "+2347013448376", whatsapp: null, supportHours: null, businessAddress: "Owner-configured address" };
  const html = renderToStaticMarkup(<PublishedPolicyDocument load={{ status: "published", policy: v2 }} slug="privacy" store={store} />);
  assert.match(html, /Approved copy for privacy\./);
  assert.doesNotMatch(html, /Approved copy for cookies/);
  assert.match(html, /mailto:owner@example\.test/);
  assert.match(html, /tel:\+2347013448376/);
  assert.match(html, /Owner-configured address/);
  assert.equal((html.match(/<h[1-6][^>]*>Privacy Policy<\/h[1-6]>/g) ?? []).length, 1, "the Markdown title is not repeated under the page title");
  assert.match(html, /href="\/policies\/shipping-and-delivery"/);
  assert.match(html, /href="\/policies\/cookies"/);
});

test("policy Markdown renders accessible tables and escaped content without executing HTML", () => {
  const hostile = "## Orders\n\n<script>alert(1)</script> and <img src=x onerror=alert(2)>\n\n| Destination | Estimate |\n| --- | --- |\n| Lagos | 4–5 days |";
  const html = renderToStaticMarkup(<PolicyText content={hostile} size="page" />);
  assert.doesNotMatch(html, /<script|<img/i, "markup in policy text is escaped, never injected");
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /<table/);
  assert.match(html, /scope="col"/);
  assert.match(html, /4–5 days/);
  assert.match(html, /<h3 id="policy-orders"/);
  assert.deepEqual(policyOutline(hostile).map((heading) => heading.id), ["policy-orders"]);
  assert.doesNotMatch(renderToStaticMarkup(<PolicyText content={v2.content} />), /id="policy-/);
  assert.equal(formatPublishedDate("not a date"), "");
});

test("policy Markdown divider checks handle long near-matches and keep trailing URL punctuation in text", () => {
  const content = `Introductory line\n${" ".repeat(32_000)}x\n\nA | B\n:--- | ---:\nleft | right\n\nC | D\n--- | ---\nfoo | bar\n\nSee https://example.test/refunds.`;
  const html = renderToStaticMarkup(<PolicyText content={content} />);
  assert.equal((html.match(/<table/g) ?? []).length, 2);
  assert.match(html, /href="https:\/\/example\.test\/refunds"/);
  assert.match(html, /<\/a>\.<\/span>/);
});

test("policy contact uses a support-page link when owner-managed contacts are unavailable", () => {
  const html = renderToStaticMarkup(<PublishedPolicyDocument load={{ status: "published", policy: v2 }} slug="privacy" store={null} />);
  assert.match(html, /href="\/support"/);
  assert.doesNotMatch(html, /aurayfahion@gmail\.com|07013448376|Aguda Complex/);
});

test("required policy acceptance does not opt a customer into marketing or tracking", () => {
  const html = renderToStaticMarkup(<ReviewStep
    draft={EMPTY_DETAILS}
    policy={v2}
    accepted={false}
    totalKobo={1000}
    disabled={false}
    submitting={false}
    onAcceptedChange={() => undefined}
    onEdit={() => undefined}
    onPlace={() => undefined}
  />);
  assert.match(html, /I have read and accept the Legal and Policies collection/);
  assert.match(html, /This does not sign you up to any marketing/);
  assert.doesNotMatch(html, /checked=""|marketing consent|tracking consent/);
});
