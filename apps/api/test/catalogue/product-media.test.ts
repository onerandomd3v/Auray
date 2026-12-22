import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { PgDialect } from "drizzle-orm/pg-core";
import { ProductMediaService } from "../../src/catalogue/product-media.service.js";
import { ProviderError, type ObjectStorage } from "../../src/providers/contracts.js";

const productId = "00000000-0000-4000-8000-000000000001";
const mediaId = "00000000-0000-4000-8000-000000000002";

function fixture(storageOverride: Partial<ObjectStorage> = {}, readyUpdateReturnsRow = true, deleteRowFailures = 0, hideUploadFailure = false) {
  const calls: Array<{ query: string; params: unknown[] }> = [];
  let state = "ready";
  let uploadProtocol = "conditional";
  let orphanState: string | null = null;
  let orphanKey = "products/test/one.webp";
  let uploadActive = false;
  let uploadAgeMs = 0;
  let finishOnLock = false;
  const db = {
    execute: async (query: { queryChunks: unknown[] }) => {
      const result = new PgDialect().sqlToQuery(query as never); calls.push({ query: result.sql, params: result.params });
      if (result.sql.startsWith("select id,deletion_state from products")) return { rows: [{ id: productId, deletion_state: "active" }] };
      if (result.sql.startsWith("select id from products")) return { rows: [{ id: productId }] };
      if (result.sql.startsWith("select pg_advisory_xact_lock")) return { rows: [] };
      if (result.sql.startsWith("select pg_try_advisory_xact_lock")) { if (finishOnLock && !uploadActive) state = "ready"; return { rows: [{ acquired: !uploadActive }] }; }
      if (result.sql.startsWith("insert into product_media_orphans(media_id,product_id,storage_key,upload_protocol,state,last_error)")) return { rows: [] };
      if (result.sql.startsWith("select pm.id,pm.storage_key as \"storageKey\" from product_media")) return { rows: state === "deleting" && orphanState === null ? [{ id: mediaId, storageKey: "products/test/one.webp" }] : [] };
      if (result.sql.startsWith("insert into product_media_orphans")) { orphanState = "uploading"; orphanKey = String(result.params[2]); return { rows: [] }; }
      if (result.sql.startsWith("delete from product_media_orphans")) { orphanState = null; return { rows: [] }; }
      if (result.sql.startsWith("select state from product_media_orphans")) return { rows: orphanState ? [{ state: orphanState }] : [] };
      if (result.sql.startsWith("select storage_key as \"storageKey\",state from product_media_orphans")) return { rows: orphanState ? [{ storageKey: orphanKey, state: orphanState }] : [] };
      if (result.sql.startsWith("select id,media_id as \"mediaId\",storage_key as \"storageKey\"")) return { rows: orphanState === "pending" || orphanState === "uploading" || (orphanState === "fenced" && state !== "deleted") ? [{ id: "00000000-0000-4000-8000-000000000003", mediaId, storageKey: orphanKey, uploadProtocol: "conditional", state: orphanState }] : [] };
      if (result.sql.startsWith("update product_media_orphans set state='pending'")) { if (orphanState === "uploading" || orphanState === "pending") orphanState = "pending"; return { rows: result.sql.includes("returning") && orphanState ? [{ id: "00000000-0000-4000-8000-000000000003", storageKey: orphanKey }] : [] }; }
      if (result.sql.startsWith("update product_media_orphans set state='fenced'")) { orphanState = "fenced"; return { rows: [] }; }
      if (result.sql.startsWith("insert into product_media")) { state = "uploading"; return { rows: [{ id: mediaId, productId, url: "https://media.example.test/test.webp", altText: "Linen shirt", position: 0 }] }; }
      if (result.sql.startsWith("select id from product_media where id") && result.sql.includes("storage_state='uploading'")) return { rows: state === "uploading" ? [{ id: mediaId }] : [] };
      if (result.sql.startsWith("update product_media set storage_state='ready'")) { if (readyUpdateReturnsRow) state = "ready"; return { rows: readyUpdateReturnsRow ? [{ id: mediaId, productId, url: "https://media.example.test/test.webp", altText: "Linen shirt", position: 0 }] : [] }; }
      if (result.sql.startsWith("select id,product_id as \"productId\",storage_key")) return { rows: [{ id: mediaId, productId, storageKey: "products/test/one.webp", uploadProtocol, storageState: state }] };
      if (result.sql.startsWith("update product_media set storage_state='deleting'")) { if (hideUploadFailure && result.sql.includes("storage_state in ('uploading','ready','deleting')")) throw new Error("temporary database hide failure"); state = "deleting"; return { rows: result.sql.includes("returning id") ? [{ id: mediaId }] : [] }; }
      if (result.sql.startsWith("delete from product_media")) { if (deleteRowFailures > 0) { deleteRowFailures -= 1; throw new Error("temporary database delete failure"); } state = "deleted"; return { rows: [] }; }
      if (result.sql.startsWith("select id,product_id as \"productId\",public_url")) return { rows: [{ id: mediaId, productId, storageState: state, uploadStartedAt: new Date(Date.now() - uploadAgeMs) }] };
      if (result.sql.startsWith("select storage_state as state from product_media")) return { rows: [{ state }] };
      return { rows: [] };
    },
  };
  Object.assign(db, { transaction: async <T>(callback: (tx: typeof db) => Promise<T>) => callback(db) });
  const storage: ObjectStorage = { uploadIfAbsent: storageOverride.uploadIfAbsent ?? (async () => {}), putRecoveryFence: async () => {}, get: async (key) => ({ key, body: Buffer.alloc(0), contentType: "image/webp" }), delete: async () => {}, ...storageOverride };
  return { service: new ProductMediaService(db as never, storage), calls, storage, setState(value: string) { state = value; }, setUploadProtocol(value: string) { uploadProtocol = value; }, setUploadActive(value: boolean) { uploadActive = value; }, setOrphanState(value: string | null) { orphanState = value; }, setUploadAge(value: number) { uploadAgeMs = value; }, finishOnLock() { finishOnLock = true; } };
}

async function validImage(): Promise<Buffer> { return sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 32, g: 80, b: 120 } } }).png().toBuffer(); }

function webpChunk(type: string, body: Buffer): Buffer {
  const chunk = Buffer.alloc(8 + body.length + (body.length % 2));
  chunk.write(type, 0, 4, "ascii"); chunk.writeUInt32LE(body.length, 4); body.copy(chunk, 8);
  return chunk;
}

async function animatedWebp(): Promise<Buffer> {
  const frames = await Promise.all([
    sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 32, g: 80, b: 120 } } }).webp().toBuffer(),
    sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 180, g: 40, b: 20 } } }).webp().toBuffer(),
  ]);
  const frameChunks = frames.map((frame) => {
    const chunks = frame.subarray(12);
    const frameHeader = Buffer.alloc(16);
    frameHeader.writeUIntLE(3, 6, 3); frameHeader.writeUIntLE(3, 9, 3); frameHeader.writeUIntLE(100, 12, 3);
    return webpChunk("ANMF", Buffer.concat([frameHeader, chunks]));
  });
  const extended = Buffer.alloc(10); extended[0] = 0x02; extended.writeUIntLE(3, 4, 3); extended.writeUIntLE(3, 7, 3);
  const animation = Buffer.alloc(6);
  const payload = Buffer.concat([webpChunk("VP8X", extended), webpChunk("ANIM", animation), ...frameChunks]);
  const result = Buffer.alloc(12 + payload.length); result.write("RIFF", 0, 4, "ascii"); result.writeUInt32LE(payload.length + 4, 4); result.write("WEBP", 8, 4, "ascii"); payload.copy(result, 12);
  return result;
}

test("product image upload verifies decoded bytes, creates controlled key and persists only after R2", async (context) => {
  const previous = process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN; process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = "https://media.example.test";
  context.after(() => { if (previous === undefined) delete process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN; else process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = previous; });
  let uploaded: { key: string; contentType: string; cacheControl?: string } | undefined;
  const { service, calls } = fixture({ uploadIfAbsent: async (object) => { uploaded = object; } });
  const body = await validImage();
  const result = await service.upload(productId, { buffer: body, size: body.length, mimetype: "image/png" }, " Linen shirt ");
  assert.equal(result.id, mediaId);
  assert.match(uploaded?.key ?? "", new RegExp(`^products/${productId}/[0-9a-f-]{36}\\.png$`));
  assert.equal(uploaded?.contentType, "image/png");
  assert.match(uploaded?.cacheControl ?? "", /immutable/);
  assert.ok(calls.findIndex((call) => call.query.startsWith("insert into product_media")) < calls.findIndex((call) => call.query.startsWith("update product_media set storage_state='ready'")));
});

test("animated WebP uploads decode every frame within the total pixel budget", async (context) => {
  const previous = process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN; process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = "https://media.example.test";
  context.after(() => { if (previous === undefined) delete process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN; else process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = previous; });
  const { service } = fixture();
  const staticWebp = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 32, g: 80, b: 120 } } }).webp().toBuffer();
  await service.upload(productId, { buffer: staticWebp, size: staticWebp.length, mimetype: "image/webp" }, "Static garment");
  const animated = await animatedWebp();
  const metadata = await sharp(animated, { animated: true, pages: -1 }).metadata();
  assert.equal(metadata.pages, 2, "test fixture contains two frames");
  const secondFrameChunk = Math.max(animated.lastIndexOf(Buffer.from("VP8L")), animated.lastIndexOf(Buffer.from("VP8 ")));
  assert.notEqual(secondFrameChunk, -1);
  animated[secondFrameChunk + 8] = 0xff;
  await assert.rejects(service.upload(productId, { buffer: animated, size: animated.length, mimetype: "image/webp" }, "Animated garment"), (error: unknown) => error instanceof Error && error.message.includes("IMAGE_CONTENT_INVALID"));
});

test("upload recovery fences its key if the media row disappears before it can be marked ready", async (context) => {
  const previous = process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN; process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = "https://media.example.test";
  context.after(() => { if (previous === undefined) delete process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN; else process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = previous; });
  const deletedKeys: string[] = []; const fencedKeys: string[] = [];
  const { service } = fixture({ delete: async (key) => { deletedKeys.push(key); }, putRecoveryFence: async (key) => { fencedKeys.push(key); } }, false);
  const body = await validImage();
  await assert.rejects(service.upload(productId, { buffer: body, size: body.length, mimetype: "image/png" }, "Linen shirt"), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409);
  assert.equal(deletedKeys.length, 0);
  assert.match(fencedKeys[0]!, new RegExp(`^products/${productId}/[0-9a-f-]{36}\\.png$`));
});

test("failed recovery fence leaves a durable pending row for retry", async (context) => {
  const previous = process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN; process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = "https://media.example.test";
  context.after(() => { if (previous === undefined) delete process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN; else process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = previous; });
  const { service, calls } = fixture({ putRecoveryFence: async () => { throw new ProviderError("R2", "retryable", true); } }, false);
  const body = await validImage();
  await assert.rejects(service.upload(productId, { buffer: body, size: body.length, mimetype: "image/png" }, "Linen shirt"), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409);
  assert.ok(calls.some((call) => call.query.startsWith("update product_media_orphans set state='pending'")), "the unresolved key remains durably queued");
});

test("upload compensation keeps the object if PostgreSQL cannot hide its ready row", async (context) => {
  const previous = process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN; process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = "https://media.example.test";
  context.after(() => { if (previous === undefined) delete process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN; else process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = previous; });
  let deletes = 0; let fences = 0;
  const { service, calls } = fixture({ uploadIfAbsent: async () => {}, delete: async () => { deletes += 1; }, putRecoveryFence: async () => { fences += 1; } }, false, 0, true);
  const body = await validImage();
  await assert.rejects(service.upload(productId, { buffer: body, size: body.length, mimetype: "image/png" }, "Linen shirt"), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409);
  assert.equal(deletes, 0, "do not remove a provider object while its database row may still be public");
  assert.equal(fences, 0, "do not fence until the database transaction has hidden the catalogue row");
  assert.equal(calls.some((call) => call.query.startsWith("update product_media set storage_state='deleting'")), true);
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
  let uploads = 0; const { service } = fixture({ uploadIfAbsent: async () => { uploads += 1; } });
  const valid = await validImage();
  for (const input of [
    { buffer: valid, size: valid.length, mimetype: "image/jpeg" },
    { buffer: Buffer.from([137,80,78,71,13,10,26,10]), size: 8, mimetype: "image/png" },
    { buffer: Buffer.alloc(0), size: 0, mimetype: "image/png" },
    { buffer: Buffer.alloc(10 * 1024 * 1024 + 1), size: 10 * 1024 * 1024 + 1, mimetype: "image/png" },
  ]) await assert.rejects(service.upload(productId, input, "Linen shirt"));
  assert.equal(uploads, 0);
});

test("failed or ambiguous R2 upload leaves a durable fenced recovery record", async (context) => {
  const previous = process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN; process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = "https://media.example.test";
  context.after(() => { if (previous === undefined) delete process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN; else process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = previous; });
  let deletes = 0; let fences = 0; const { service, calls } = fixture({ uploadIfAbsent: async () => { throw new ProviderError("R2", "permission", false); }, delete: async () => { deletes += 1; }, putRecoveryFence: async () => { fences += 1; } });
  const body = await validImage();
  await assert.rejects(service.upload(productId, { buffer: body, size: body.length, mimetype: "image/png" }, "Linen shirt"), ProviderError);
  assert.equal(deletes, 0, "an ambiguous/failed put is not raced with a compensating delete");
  assert.equal(fences, 1, "the same key is fenced instead of deleted");
  assert.ok(calls.some((call) => call.query.startsWith("insert into product_media")));
  assert.ok(calls.some((call) => call.query.startsWith("update product_media_orphans set state='fenced'")));
  assert.ok(calls.some((call) => call.query.startsWith("delete from product_media_orphans")) === false, "fenced recovery evidence is retained");
});

test("reconciliation waits for an active upload, then its fence defeats a delayed conditional PUT", async (context) => {
  const previous = process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN; process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = "https://media.example.test";
  context.after(() => { if (previous === undefined) delete process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN; else process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = previous; });
  let startPut!: () => void; let finishPut!: () => void; let fenceExists = false;
  const putStarted = new Promise<void>((resolve) => { startPut = resolve; });
  const delayedPut = new Promise<void>((resolve) => { finishPut = resolve; });
  const { service, calls, setUploadActive, setOrphanState } = fixture({
    uploadIfAbsent: async () => { startPut(); await delayedPut; if (fenceExists) throw new ProviderError("R2", "terminal", false); },
    putRecoveryFence: async () => { fenceExists = true; },
  });
  const body = await validImage();
  setUploadActive(true);
  const request = service.upload(productId, { buffer: body, size: body.length, mimetype: "image/png" }, "Linen shirt");
  await putStarted;
  setOrphanState("pending");
  const beforeReconcile = calls.length;
  assert.deepEqual(await service.reconcilePending(), { scanned: 1, fenced: 0, deferred: 1, manualReview: 0 });
  const busyAttempt = calls.slice(beforeReconcile);
  assert.ok(busyAttempt.findIndex((call) => call.query.startsWith("select pg_try_advisory_xact_lock")) >= 0,
    "reconciliation checks the active upload lock");
  assert.equal(busyAttempt.some((call) => call.query.startsWith("update product_media_orphans set state='pending',attempts=")), false,
    "a busy upload is not claimed or counted as an attempt");
  setUploadActive(false); // The API process/request is gone; R2 still has a delayed operation.
  assert.deepEqual(await service.reconcilePending(), { scanned: 1, fenced: 1, deferred: 0, manualReview: 0 });
  finishPut();
  await assert.rejects(request, ProviderError);
  assert.equal(fenceExists, true, "the late create-only PUT cannot replace the marker");
});

test("a timed-out fence response is retried safely after a crash, and fenced records are retained", async () => {
  let attempts = 0;
  const { service, setOrphanState, setState } = fixture({ putRecoveryFence: async () => { attempts += 1; if (attempts === 1) throw new ProviderError("R2", "retryable", true); } });
  setState("deleting");
  setOrphanState("pending");
  assert.deepEqual(await service.reconcilePending(), { scanned: 1, fenced: 0, deferred: 1, manualReview: 0 });
  setOrphanState("pending"); // Simulates process restart with durable DB state after an unconfirmed provider response.
  assert.deepEqual(await service.reconcilePending(), { scanned: 1, fenced: 1, deferred: 0, manualReview: 0 });
  assert.equal(attempts, 2, "the same idempotent fence is retried");
  assert.deepEqual(await service.reconcilePending(), { scanned: 0, fenced: 0, deferred: 0, manualReview: 0 });
  assert.equal(attempts, 2, "a retained fenced marker is not deleted or needlessly rewritten");
});

test("database cleanup failure after fencing stays eligible for reconciliation", async () => {
  const { service, setState, setOrphanState } = fixture({}, true, 1);
  setState("uploading"); setOrphanState("pending");
  assert.deepEqual(await service.reconcilePending(), { scanned: 1, fenced: 0, deferred: 1, manualReview: 0 });
  setState("deleting"); setOrphanState("fenced");
  assert.deepEqual(await service.reconcilePending(), { scanned: 1, fenced: 1, deferred: 0, manualReview: 0 },
    "a retained remote marker lets a later run finish database cleanup without another PUT");
});

test("owner removal recovers a stranded upload only when its database writer is no longer active", async (context) => {
  const previous = process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN; process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = "https://media.example.test";
  context.after(() => { if (previous === undefined) delete process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN; else process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = previous; });
  const { service, calls, setState, setOrphanState } = fixture();
  const body = await validImage();
  await service.upload(productId, { buffer: body, size: body.length, mimetype: "image/png" }, "Linen shirt");
  setState("uploading"); setOrphanState("uploading"); // Simulate process loss after the durable reservation and before upload completion.
  await service.delete(mediaId);
  assert.ok(calls.some((call) => call.query.startsWith("select pg_try_advisory_xact_lock")), "cleanup acquires the per-upload fence before changing state");
  assert.ok(calls.some((call) => call.query.startsWith("update product_media set storage_state='deleting'") && call.query.includes("storage_state='uploading'")), "recovery changes the abandoned row into a durable cleanup state");
});

test("media list protects the reservation handoff and rereads state after acquiring a stale upload lock", async () => {
  const { service, calls, setState, setUploadActive, setUploadAge, finishOnLock } = fixture();
  setState("uploading");
  setUploadActive(true);
  assert.equal((await service.list(productId))[0]?.uploadActive, true);
  setUploadActive(false);
  assert.equal((await service.list(productId))[0]?.uploadActive, true,
    "a reservation-to-advisory-lock handoff cannot be exposed as an interrupted upload");
  setUploadAge(3 * 60_000);
  finishOnLock();
  const refreshed = (await service.list(productId))[0];
  assert.ok(calls.some((call) => call.query.startsWith("select pg_try_advisory_xact_lock")));
  assert.equal(refreshed?.storageState, "ready", "the list rereads the row after acquiring the lock to avoid stale uploading status");
});

test("delete marks media hidden before the provider call and retains a retryable row on R2 failure", async () => {
  let deletes = 0; const { service, calls } = fixture({ delete: async () => { deletes += 1; throw new ProviderError("R2", "retryable", true); } });
  await assert.rejects(service.delete(mediaId), ProviderError);
  assert.equal(deletes, 1);
  assert.ok(calls.some((call) => call.query.startsWith("update product_media set storage_state='deleting'")));
  assert.equal(calls.some((call) => call.query.startsWith("delete from product_media")), false);
});

test("scheduled reconciliation retries failed deletion of a completed conditional upload", async () => {
  let deletes = 0;
  const { service, setState } = fixture({ delete: async () => { deletes += 1; if (deletes === 1) throw new ProviderError("R2", "retryable", true); } });
  await assert.rejects(service.delete(mediaId), ProviderError);
  assert.equal(deletes, 1);
  assert.deepEqual(await service.reconcilePending(), { scanned: 1, fenced: 0, deferred: 0, manualReview: 0 });
  assert.equal(deletes, 2, "completed conditional media is retried with idempotent R2 DELETE");
  setState("deleted");
});

test("completed legacy media deletion retries after an R2 failure without manual review", async () => {
  let deletes = 0;
  const { service, calls, setUploadProtocol } = fixture({ delete: async () => { deletes += 1; if (deletes === 1) throw new ProviderError("R2", "retryable", true); } });
  setUploadProtocol("legacy");
  await assert.rejects(service.delete(mediaId), ProviderError);
  assert.deepEqual(await service.reconcilePending(), { scanned: 1, fenced: 0, deferred: 0, manualReview: 0 });
  assert.equal(deletes, 2, "the known completed object is safely deleted again");
  assert.equal(calls.some((call) => call.query.startsWith("insert into product_media_orphans") && call.query.includes("storage_state in ('uploading','deleting')")), false,
    "reconciliation only classifies in-progress legacy uploads for manual review");
});

test("ambiguous legacy uploads remain in manual review", async () => {
  const { service, calls, setState, setUploadProtocol } = fixture();
  setState("uploading"); setUploadProtocol("legacy");
  await assert.rejects(service.delete(mediaId), /MEDIA_RECOVERY_REQUIRES_REVIEW/);
  assert.equal(calls.some((call) => call.query.startsWith("insert into product_media_orphans") && call.query.includes("manual_review")), true);
  assert.equal(calls.some((call) => call.query.startsWith("delete from product_media")), false);
});

test("R2 success followed by database failure stays hidden and can be retried idempotently", async () => {
  let deletes = 0;
  const { service, calls } = fixture({ delete: async () => { deletes += 1; } }, true, 1);
  await assert.rejects(service.delete(mediaId), /temporary database delete failure/);
  assert.equal(calls.some((call) => call.query.startsWith("update product_media set storage_state='deleting'")), true);
  assert.equal(calls.some((call) => call.query.startsWith("delete from product_media")), true);
  await service.delete(mediaId);
  assert.equal(deletes, 2, "retry tolerates the provider object already being absent");
  assert.equal(calls.at(-1)?.query.startsWith("delete from product_media"), true);
});
