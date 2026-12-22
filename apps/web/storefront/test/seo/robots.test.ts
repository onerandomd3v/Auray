import assert from "node:assert/strict";
import test from "node:test";
import manifest from "../../src/app/manifest";
import robots, { dynamic } from "../../src/app/robots";

test("robots route is dynamic and allows crawlers to read page-level noindex directives", () => {
  assert.equal(dynamic, "force-dynamic");
  const previousOrigin = process.env.NEXT_PUBLIC_SITE_URL;
  try {
    process.env.NEXT_PUBLIC_SITE_URL = "https://store.example.test";
    const result = robots();
    const rule = Array.isArray(result.rules) ? result.rules[0] : result.rules;
    assert.equal(rule?.allow, "/");
    assert.equal(rule?.disallow, undefined);
    assert.equal(result.sitemap, "https://store.example.test/sitemap.xml");
  } finally {
    if (previousOrigin === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
    else process.env.NEXT_PUBLIC_SITE_URL = previousOrigin;
  }
});

test("manifest uses host-relative start and icon URLs", () => {
  const result = manifest();
  assert.equal(result.start_url, "/");
  assert.ok(result.icons?.every((icon) => icon.src.startsWith("/")));
  assert.ok(!JSON.stringify(result).includes("localhost"));
});
