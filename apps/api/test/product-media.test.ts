import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { PgDialect } from "drizzle-orm/pg-core";
import { ProductMediaService } from "../src/catalogue/product-media.service.js";
import { ProviderError, type ObjectStorage } from "../src/providers/contracts.js";

const productId = "00000000-0000-4000-8000-000000000001";
const mediaId = "00000000-0000-4000-8000-000000000002";

function fixture(storageOverride: Partial<ObjectStorage> = {}) {
  const calls: Array<{ query: string; params: unknown[] }> = [];
  let state = "ready";
  const db = {
    execute: async (query: { queryChunks: unknown[] }) => {
      const result = new PgDialect().sqlToQuery(query as never); calls.push({ query: result.sql, params: result.params });
      if (result.sql.startsWith("select id from products")) return { rows: [{ id: productId }] };
      if (result.sql.startsWith("insert into product_media")) { state = "uploading"; return { rows: [{ id: mediaId, productId, url: "https://media.example.test/test.webp", altText: "Linen shirt", position: 0 }] }; }
      if (result.sql.startsWith("update product_media set storage_state='ready'")) { state = "ready"; return { rows: [{ id: mediaId, productId, url: "https://media.example.test/test.webp", altText: "Linen shirt", position: 0 }] }; }
      if (result.sql.startsWith("select id,product_id as \"productId\",storage_key")) return { rows: [{ id: mediaId, productId, storageKey: "products/test/one.webp", storageState: state }] };
      if (result.sql.startsWith("update product_media set storage_state='deleting'")) { state = "deleting"; return { rows: [] }; }
      if (result.sql.startsWith("delete from product_media")) { state = "deleted"; return { rows: [] }; }
      if (result.sql.startsWith("select id,product_id as \"productId\",public_url")) return { rows: [{ id: mediaId, productId, storageState: state }] };
      return { rows: [] };
    },
  };
  const storage: ObjectStorage = { upload: async () => {}, get: async (key) => ({ key, body: Buffer.alloc(0), contentType: "image/webp" }), delete: async () => {}, ...storageOverride };
  return { service: new ProductMediaService(db as never, storage), calls, storage };
}

async function validImage(): Promise<Buffer> { return sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 32, g: 80, b: 120 } } }).png().toBuffer(); }

test("product image upload verifies decoded bytes, creates controlled key and persists only after R2", async (context) => {
  const previous = process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN; process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = "https://media.example.test";
  context.after(() => { if (previous === undefined) delete process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN; else process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = previous; });
  let uploaded: { key: string; contentType: string; cacheControl?: string } | undefined;
  const { service, calls } = fixture({ upload: async (object) => { uploaded = object; } });
  const body = await validImage();
  const result = await service.upload(productId, { buffer: body, size: body.length, mimetype: "image/png" }, " Linen shirt ");
  assert.equal(result.id, mediaId);
  assert.match(uploaded?.key ?? "", new RegExp(`^products/${productId}/[0-9a-f-]{36}\\.png$`));
  assert.equal(uploaded?.contentType, "image/png");
  assert.match(uploaded?.cacheControl ?? "", /immutable/);
  assert.ok(calls.findIndex((call) => call.query.startsWith("insert into product_media")) < calls.findIndex((call) => call.query.startsWith("update product_media set storage_state='ready'")));
});

test("upload fails closed when the public media origin is not configured", async (context) => {
  const previous = process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN; delete process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN;
  context.after(() => { if (previous !== undefined) process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = previous; });
  const { service, calls } = fixture(); const body = await validImage();
  await assert.rejects(service.upload(productId, { buffer: body, size: body.length, mimetype: "image/png" }, "Linen shirt"), ProviderError);
  assert.equal(calls.some((call) => call.query.startsWith("insert into product_media")), false);
});

test("product media rejects MIME spoofing, malformed, empty and oversized content before provider writes", async (context) => {
  const previous = process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN; process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = "https://media.example.test";
  context.after(() => { if (previous === undefined) delete process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN; else process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = previous; });
  let uploads = 0; const { service } = fixture({ upload: async () => { uploads += 1; } });
  const valid = await validImage();
  for (const input of [
    { buffer: valid, size: valid.length, mimetype: "image/jpeg" },
    { buffer: Buffer.from([137,80,78,71,13,10,26,10]), size: 8, mimetype: "image/png" },
    { buffer: Buffer.alloc(0), size: 0, mimetype: "image/png" },
    { buffer: Buffer.alloc(10 * 1024 * 1024 + 1), size: 10 * 1024 * 1024 + 1, mimetype: "image/png" },
  ]) await assert.rejects(service.upload(productId, input, "Linen shirt"));
  assert.equal(uploads, 0);
});

test("failed R2 upload retains a retryable uploading record for safe recovery", async (context) => {
  const previous = process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN; process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = "https://media.example.test";
  context.after(() => { if (previous === undefined) delete process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN; else process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = previous; });
  let deletes = 0; const { service, calls } = fixture({ upload: async () => { throw new ProviderError("R2", "permission", false); }, delete: async () => { deletes += 1; } });
  const body = await validImage();
  await assert.rejects(service.upload(productId, { buffer: body, size: body.length, mimetype: "image/png" }, "Linen shirt"), ProviderError);
  assert.equal(deletes, 0, "an ambiguous/failed put is not raced with a compensating delete");
  assert.ok(calls.some((call) => call.query.startsWith("insert into product_media")));
  assert.equal(calls.some((call) => call.query.startsWith("delete from product_media")), false);
});

test("delete marks media hidden before the provider call and retains a retryable row on R2 failure", async () => {
  let deletes = 0; const { service, calls } = fixture({ delete: async () => { deletes += 1; throw new ProviderError("R2", "retryable", true); } });
  await assert.rejects(service.delete(mediaId), ProviderError);
  assert.equal(deletes, 1);
  assert.ok(calls.some((call) => call.query.startsWith("update product_media set storage_state='deleting'")));
  assert.equal(calls.some((call) => call.query.startsWith("delete from product_media")), false);
});
