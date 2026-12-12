import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import type { Database } from "../src/database/database.module.js";
import { CatalogueService } from "../src/catalogue/catalogue.service.js";
import { parseCatalogueQuery } from "../src/catalogue/catalogue.controller.js";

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
      if (statement.startsWith("select id,deletion_state from products")) return { rows: [{ id: "00000000-0000-4000-8000-000000000001", deletion_state: "active" }] };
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
