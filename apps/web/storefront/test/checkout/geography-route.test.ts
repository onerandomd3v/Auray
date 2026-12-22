import assert from "node:assert/strict";
import test from "node:test";
import { GET, generateStaticParams } from "../../src/app/api/geography/[country]/route";

test("geography route serves static per-country subdivisions and rejects unknown codes", async () => {
  const params = generateStaticParams();
  assert.equal(params.length, 249);
  const nigeria = await GET(new Request("http://localhost/api/geography/NG"), { params: Promise.resolve({ country: "NG" }) });
  assert.equal(nigeria.status, 200);
  const payload = await nigeria.json() as { subdivisions: Array<{ code: string; countryCode: string }>; hasSubdivisions: boolean };
  assert.equal(payload.hasSubdivisions, true);
  assert.equal(payload.subdivisions.length, 37);
  assert.ok(payload.subdivisions.every(({ countryCode }) => countryCode === "NG"));
  assert.ok(payload.subdivisions.some(({ code }) => code === "NG-LA"));

  const unknown = await GET(new Request("http://localhost/api/geography/ZZ"), { params: Promise.resolve({ country: "ZZ" }) });
  assert.equal(unknown.status, 404);
});
