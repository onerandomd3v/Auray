import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import type { Database } from "../../src/database/database.module.js";
import { CatalogueService } from "../../src/catalogue/catalogue.service.js";
import { parseCatalogueQuery } from "../../src/catalogue/catalogue.controller.js";

test("raw public catalogue query parsing rejects unknown and repeated parameters", () => {
  assert.throws(() => parseCatalogueQuery({ limit: "24", extra: "x" }, ["limit", "cursor"]), { status: 400 });
  assert.throws(() => parseCatalogueQuery({ limit: ["24", "25"] }, ["limit", "cursor"]), { status: 400 });
});

test("catalogue cursors and decimal limits reject malformed forms before database access", async () => {
  const catalogue=new CatalogueService(undefined);
  for(const limit of ["0x10","1e2","01","0"]) {
    await assert.rejects(catalogue.productsPublic({limit}), (error:unknown)=>typeof error==="object"&&error!==null&&"getStatus" in error&&(error as {getStatus():number}).getStatus()===400);
  }
  await assert.rejects(catalogue.categoriesPublic({cursor:""}), (error:unknown)=>typeof error==="object"&&error!==null&&"getStatus" in error&&(error as {getStatus():number}).getStatus()===400);
  await assert.rejects(catalogue.productsPublic({cursor:"%%%"}), (error:unknown)=>typeof error==="object"&&error!==null&&"getStatus" in error&&(error as {getStatus():number}).getStatus()===400);
  await assert.rejects(catalogue.adminProductCreate({categoryId:"00000000-0000-4000-8000-000000000001",slug:"valid-slug",name:"bad\0name"}), (error:unknown)=>typeof error==="object"&&error!==null&&"getStatus" in error&&(error as {getStatus():number}).getStatus()===400);
  const adminFilters={q:"",categoryId:null,status:null};
  const filterHash=createHash("sha256").update(JSON.stringify(adminFilters)).digest().subarray(0,16).toString("base64url");
  const malformedAdminCursor=Buffer.from(JSON.stringify({filterHash,slug:null})).toString("base64url");
  await assert.rejects(catalogue.adminProducts({cursor:malformedAdminCursor}), (error:unknown)=>
    typeof error==="object"&&error!==null&&"getStatus" in error&&(error as {getStatus():number}).getStatus()===400,
    "a non-string admin cursor slug must return 400 before reaching the database");
});

function serviceWithReservedStock(): CatalogueService {
  const row = { id: "00000000-0000-4000-8000-000000000001", on_hand: 5, reserved: 2, sku: "S-1", size: "M", color: "Blue", color_code: null, price_kobo: "1000", is_active: true };
  const tx={execute:async(query: { queryChunks: unknown[] })=>{
    const { sql: statement } = new PgDialect().sqlToQuery(query as never);
    if(statement.startsWith("select product_id from product_variants")) return { rows: [{ product_id: row.id }] };
    if(statement.startsWith("select deletion_state from products")) return { rows: [{ deletion_state: "active" }] };
    if(statement.startsWith("select * from product_variants")) return { rows: [row] };
    if(statement.startsWith("select on_hand,reserved from variant_stock")) return { rows: [{ on_hand: 5, reserved: 2 }] };
    return { rows: [] };
  }};
  const database={transaction:async<T>(callback:(transaction:typeof tx)=>Promise<T>)=>callback(tx)} as unknown as Database;
  return new CatalogueService(database);
}

test("reserved variants reject identity and price changes while allowing only valid on-hand adjustments", async () => {
  const catalogue = serviceWithReservedStock();
  await assert.rejects(catalogue.adminVariantUpdate("00000000-0000-4000-8000-000000000001", { sku: "S-2" }),
    (error: unknown) => typeof error === "object" && error !== null && "getStatus" in error && (error as {getStatus():number}).getStatus() === 409);
  await assert.rejects(catalogue.adminVariantUpdate("00000000-0000-4000-8000-000000000001", { onHand: -1 }),
    (error: unknown) => typeof error === "object" && error !== null && "getStatus" in error && (error as {getStatus():number}).getStatus() === 400);
  await assert.rejects(catalogue.adminVariantUpdate("00000000-0000-4000-8000-000000000001", { onHand: 1 }),
    (error: unknown) => typeof error === "object" && error !== null && "getStatus" in error && (error as {getStatus():number}).getStatus() === 409);
});

test("variant unique constraints return distinct structured SKU and option conflicts", async () => {
  for (const [constraint, code] of [
    ["product_variants_sku_unique", "SKU_CONFLICT"],
    ["product_variants_product_size_color_uq", "VARIANT_OPTIONS_CONFLICT"],
  ]) {
    const tx = { execute: async (query: { queryChunks: unknown[] }) => {
      const { sql: statement } = new PgDialect().sqlToQuery(query as never);
      if (statement.startsWith("select id,deletion_state,revision from products")) return { rows: [{ id: "00000000-0000-4000-8000-000000000001", deletion_state: "active", revision: 1 }] };
      if (statement.startsWith("insert into product_variants"))
      throw { code: "23505", constraint };
      return { rows: [] };
    } };
    const database = { transaction: async <T>(callback: (transaction: typeof tx) => Promise<T>) => callback(tx) } as unknown as Database;
    const catalogue = new CatalogueService(database);
    await assert.rejects(
      catalogue.adminVariantCreate("00000000-0000-4000-8000-000000000001", { sku: "LINEN-OLIVE-M", size: "M", color: "Olive", priceKobo: 1000 }),
      (error: unknown) => {
        if (typeof error !== "object" || error === null || !("getStatus" in error) || !("getResponse" in error)) return false;
        const conflict = error as { getStatus(): number; getResponse(): unknown };
        return conflict.getStatus() === 409 && JSON.stringify(conflict.getResponse()).includes(code);
      },
    );
  }
});

function productStatusService(currentRevision: number, readyImage: boolean) {
  const statements: string[] = [];
  const productId = "00000000-0000-4000-8000-000000000001";
  const tx = { execute: async (query: { queryChunks: unknown[] }) => {
    const { sql: statement } = new PgDialect().sqlToQuery(query as never);
    statements.push(statement);
    if (statement.includes("from products where id=$1 for update")) return { rows: [{ id: productId, categoryId: "00000000-0000-4000-8000-000000000002", status: "draft", deletionState: "active", revision: currentRevision }] };
    if (statement.startsWith("select c.parent_id as \"parentId\"")) return { rows: [{ parentId: "00000000-0000-4000-8000-000000000003", grandparentId: null }] };
    if (statement.includes("from product_media")) return { rows: readyImage ? [{ one: 1 }] : [] };
    if (statement.startsWith("update products set status")) return { rows: [{ id: productId, status: "published", revision: currentRevision + 1 }] };
    return { rows: [] };
  } };
  const database = { transaction: async <T>(callback: (transaction: typeof tx) => Promise<T>) => callback(tx) } as unknown as Database;
  return { service: new CatalogueService(database), statements, transaction: tx };
}

test("product publication is atomic with required ready image evidence and expected revision", async () => {
  const mcpActor = {
    kind: "mcp-integration" as const, integrationId: "integration-1", clientId: "client-1", requestId: "request-1", scopes: ["catalogue:write" as const],
  };
  const withoutImage = productStatusService(3, false);
  await assert.rejects(withoutImage.service.adminProductStatus("00000000-0000-4000-8000-000000000001", "published", 3, "draft", mcpActor), (error: unknown) => {
    const value = error as { getStatus?: () => number; getResponse?: () => unknown };
    return value.getStatus?.() === 422 && JSON.stringify(value.getResponse?.()).includes("PRODUCT_IMAGE_REQUIRED");
  });
  assert.ok(withoutImage.statements.some((statement) => statement.includes("storage_state='ready'")));
  assert.equal(withoutImage.statements.some((statement) => statement.startsWith("update products set status")), false);

  const adminWithoutImage = productStatusService(3, false);
  const adminSaved = await adminWithoutImage.service.adminProductStatus("00000000-0000-4000-8000-000000000001", "published", 3, "draft");
  assert.equal(adminSaved.status, "published", "existing Admin publication behavior remains unchanged");
  assert.equal(adminWithoutImage.statements.some((statement) => statement.includes("from product_media")), false);

  const withImage = productStatusService(3, true);
  let hookTransaction: unknown;
  let committedResult: unknown;
  const hookPhases: string[] = [];
  const saved = await withImage.service.adminProductStatus("00000000-0000-4000-8000-000000000001", "published", 3, "draft", {
    ...mcpActor,
    transactionEntryHook: async () => { hookPhases.push("entry"); },
    transactionHook: async (transaction, result) => { hookTransaction = transaction; committedResult = result; hookPhases.push("result"); },
  });
  assert.equal(saved.status, "published");
  assert.equal(saved.revision, 4);
  assert.equal((hookTransaction as { kind?: string; handle?: unknown }).kind, "drizzle");
  assert.equal((hookTransaction as { handle?: unknown }).handle, withImage.transaction, "the future shared coordinator receives the same transaction used by the domain mutation");
  assert.deepEqual(hookPhases, ["entry", "result"]);
  assert.deepEqual(committedResult, saved, "the transaction result hook receives the actual saved row before commit");
  assert.equal(withImage.statements.some((statement) => statement.startsWith("update products set status")), true);
});

test("stale product status versions are rejected before publication requirements are checked", async () => {
  const { service, statements } = productStatusService(4, true);
  await assert.rejects(service.adminProductStatus("00000000-0000-4000-8000-000000000001", "published", 3, "draft"), (error: unknown) => {
    const value = error as { getStatus?: () => number; getResponse?: () => unknown };
    return value.getStatus?.() === 409 && JSON.stringify(value.getResponse?.()).includes("PRODUCT_REVISION_CONFLICT");
  });
  assert.equal(statements.some((statement) => statement.includes("from product_media")), false);
});

test("unchanged MCP product status still enlists the transaction coordinator hook", async () => {
  const { service, statements, transaction } = productStatusService(3, false);
  let hookTransaction: unknown;
  const result = await service.adminProductStatus("00000000-0000-4000-8000-000000000001", "draft", 3, "draft", {
    kind: "mcp-integration", integrationId: "integration-1", clientId: "client-1", requestId: "request-1", scopes: ["catalogue:write"],
    transactionHook: async (value) => { hookTransaction = value; },
  });
  assert.equal(result.status, "draft");
  assert.equal(result.revision, 3);
  assert.equal(hookTransaction && (hookTransaction as { handle?: unknown }).handle, transaction);
  assert.equal(statements.some((statement) => statement.startsWith("update products set status")), false);
});
