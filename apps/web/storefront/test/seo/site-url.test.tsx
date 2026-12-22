import assert from "node:assert/strict";
import test from "node:test";
import { siteUrl } from "../../src/lib/site-url";

test("site URL uses NEXT_PUBLIC_SITE_URL when set", () => {
  assert.equal(siteUrl({ NEXT_PUBLIC_SITE_URL: "https://www.example.com", NODE_ENV: "production" }).origin, "https://www.example.com");
});

test("site URL falls back to localhost and warns in production when unset", () => {
  const original = console.warn;
  const warnings: string[] = [];
  console.warn = (message: string) => void warnings.push(message);
  try {
    assert.equal(siteUrl({ NODE_ENV: "development" }).origin, "http://localhost:3000");
    assert.equal(warnings.length, 0);
    assert.equal(siteUrl({ NODE_ENV: "production" }).origin, "http://localhost:3000");
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /NEXT_PUBLIC_SITE_URL/);
  } finally {
    console.warn = original;
  }
});
