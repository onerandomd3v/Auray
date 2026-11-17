import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { config as loadEnv } from "dotenv";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { Pool, type PoolClient } from "pg";
import { test } from "node:test";
import { DatabaseReadinessService } from "../src/database/readiness.js";
import { CatalogueService, PRODUCT_CURSOR_MAX_LENGTH } from "../src/catalogue/catalogue.service.js";
import { InventoryReservationService } from "../src/inventory/inventory-reservation.service.js";
import { PolicyService, type PolicyTransaction } from "../src/policies/policy.service.js";
import { CommerceService } from "../src/commerce/commerce.service.js";
import { PaymentService } from "../src/commerce/payment.service.js";
import { ProviderError } from "../src/providers/contracts.js";
import * as commerceSchema from "../src/database/schema.js";
import type { AddressInfo } from "node:net";
import { AppModule } from "../src/app.module.js";
import { createApiApplication } from "../src/main.js";

loadEnv({ path: resolve(process.cwd(), "../../.env.local") });

async function waitForLockWaiters(pool: Pool, expected: number, pattern: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from pg_stat_activity
       where application_name = 'auray-api-integration-test'
         and pid <> pg_backend_pid() and state = 'active'
         and wait_event_type = 'Lock' and query ilike $1`,
      [`%${pattern}%`],
    );
    if (Number(rows[0]?.count ?? 0) >= expected) return;
    await new Promise((resolvePoll) => setTimeout(resolvePoll, 25));
  }
  assert.fail(`timed out waiting for ${expected} PostgreSQL lock waiters on ${pattern}`);
}

async function waitForPostgresWaitEvent(pool: Pool, event: string, pattern: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from pg_stat_activity
       where application_name = 'auray-api-integration-test'
         and pid <> pg_backend_pid() and state = 'active' and wait_event = $1 and query ilike $2`,
      [event, pattern],
    );
    if (Number(rows[0]?.count ?? 0) >= 1) return;
    await new Promise((resolvePoll) => setTimeout(resolvePoll, 20));
  }
  assert.fail(`timed out waiting for PostgreSQL event ${event} on ${pattern}`);
}

test("commerce migrations apply repeatedly and enforce database invariants", async (context) => {
  const connectionString = process.env.AURAY_TEST_DATABASE_URL;
  assert.ok(connectionString, "AURAY_TEST_DATABASE_URL is required for database integration tests");
  const target = new URL(connectionString);
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(target.hostname), "test database must be local");
  assert.equal(target.pathname, "/auray_test", "tests may only use the dedicated auray_test database");

  const pool = new Pool({ connectionString, application_name: "auray-api-integration-test", max: 32, statement_timeout: 10_000 });
  context.after(async () => pool.end());
  const readiness = new DatabaseReadinessService(pool);
  assert.equal(await readiness.isReady(), true, "readiness should succeed against the isolated PostgreSQL test database");
  const db = drizzle(pool, { schema: commerceSchema });
  const migrationsFolder = fileURLToPath(new URL("../drizzle", import.meta.url));

  await migrate(db, { migrationsFolder });
  await migrate(db, { migrationsFolder });
  await pool.query(`TRUNCATE TABLE
    active_policy, admin_sessions, admin_users, audit_events, checkout_attempts, checkout_rate_limits,
    delivery_payment_events, delivery_quotes, email_delivery_events, email_outbox,
    guest_order_tokens, order_items, orders, payment_attempts, payment_events, payment_initiation_tokens,
    policy_drafts, policy_versions, product_categories, product_media, product_variants,
    products, provider_webhook_events, refund_attempts, refund_events, refund_requests,
    stock_reservations, store_settings, variant_stock CASCADE`);

  const { rows: tables } = await pool.query<{ count: string }>(
    "select count(*)::text as count from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'",
  );
  assert.equal(Number(tables[0]?.count), 29, "expected all commerce tables in public schema");

  const { rows: adminRows } = await pool.query<{ id: number }>(
    "insert into admin_users (email, password_hash) values ($1, $2) returning id",
    ["schema-test@example.invalid", "test-hash"],
  );
  const adminId = adminRows[0]!.id;
  const policyService = new PolicyService(db);
  const approvedPolicyContent = await readFile(new URL("../../../docs/business-policy.md", import.meta.url), "utf8");
  const initialActivations = await Promise.all([
    policyService.activateInitialPolicy(approvedPolicyContent),
    policyService.activateInitialPolicy(approvedPolicyContent),
  ]);
  assert.equal(initialActivations.filter((result) => result.outcome === "activated").length, 1,
    "concurrent initial activations publish version 1 once");
  assert.equal(initialActivations[0]!.versionId, initialActivations[1]!.versionId);
  const policyId = initialActivations[0]!.versionId;
  assert.equal(Number((await pool.query("select count(*)::int as count from policy_versions")).rows[0]!.count), 1);
  assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where action like 'policy.initial_%'")).rows[0]!.count), 2);
  await assert.rejects(policyService.activateInitialPolicy(`${approvedPolicyContent}Changed`), { status: 409 });
  const { rows: categoryRows } = await pool.query<{ id: string }>(
    "insert into product_categories (slug, name) values ('test-category', 'Test category') returning id",
  );
  const { rows: productRows } = await pool.query<{ id: string }>(
    "insert into products (category_id, slug, name) values ($1, 'test-product', 'Test product') returning id",
    [categoryRows[0]!.id],
  );
  const { rows: variantRows } = await pool.query<{ id: string }>(
    "insert into product_variants (product_id, sku, size, color, price_kobo) values ($1, 'TEST-1', 'M', 'Black', 2500) returning id",
    [productRows[0]!.id],
  );

  await assert.rejects(
    pool.query("insert into variant_stock (variant_id, on_hand, reserved) values ($1, -1, 0)", [variantRows[0]!.id]),
    { code: "23514" },
    "negative stock must be rejected",
  );
  await pool.query("insert into variant_stock (variant_id, on_hand, reserved) values ($1, 5, 1)", [variantRows[0]!.id]);
  const { rows: reservationCheckoutRows } = await pool.query<{ id: string }>(
    "insert into checkout_attempts (idempotency_key, status, policy_version_id, product_total_kobo) values ('catalogue-reservation-guard', 'priced', $1, 2500) returning id",
    [policyId],
  );
  await pool.query(
    "insert into stock_reservations (checkout_attempt_id, variant_id, quantity, status) values ($1, $2, 1, 'active')",
    [reservationCheckoutRows[0]!.id, variantRows[0]!.id],
  );
  const reservationsBeforeCatalogue = (await pool.query("select * from stock_reservations order by id")).rows;

  const catalogue = new CatalogueService(drizzle(pool, { schema: commerceSchema }));
  await assert.rejects(catalogue.adminVariantUpdate(variantRows[0]!.id, { sku: "TEST-RENAMED" }), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
    "reserved variants must reject identity changes");
  await assert.rejects(catalogue.adminVariantUpdate(variantRows[0]!.id, { onHand: 0 }), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
    "on-hand stock cannot fall below reserved stock");
  await assert.rejects(catalogue.adminVariantUpdate(variantRows[0]!.id, { onHand: -1 }), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 400,
    "negative on-hand stock is invalid");
  await catalogue.adminVariantUpdate(variantRows[0]!.id, { onHand: 6 });
  assert.equal((await pool.query("select on_hand,reserved from variant_stock where variant_id=$1", [variantRows[0]!.id])).rows[0]!.reserved, 1,
    "accepted stock adjustments preserve reserved quantity");

  const childCategory = await catalogue.adminCategoryCreate({ slug: "test-child-category", name: "Test child category", parentId: categoryRows[0]!.id });
  await catalogue.adminCategoryUpdate(childCategory.id as string, { name: "Updated child category" });
  await assert.rejects(catalogue.adminCategoryUpdate(categoryRows[0]!.id, { parentId: childCategory.id }), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 400,
    "category hierarchy updates must reject cycles");
  await assert.rejects(catalogue.adminCategoryCreate({ slug: "test-child-category", name: "Duplicate category" }), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
    "category slug conflicts map to 409");
  const concurrentA = await catalogue.adminCategoryCreate({ slug: "concurrent-a", name: "Concurrent A" });
  const concurrentB = await catalogue.adminCategoryCreate({ slug: "concurrent-b", name: "Concurrent B" });
  const cycleResults = await Promise.allSettled([
    catalogue.adminCategoryUpdate(concurrentA.id as string, { parentId: concurrentB.id }),
    catalogue.adminCategoryUpdate(concurrentB.id as string, { parentId: concurrentA.id }),
  ]);
  assert.equal(cycleResults.filter((result) => result.status === "fulfilled").length, 1, "serialized category updates prevent concurrent cycles");
  assert.equal(cycleResults.filter((result) => result.status === "rejected").length, 1);
  const inactiveParent = await catalogue.adminCategoryCreate({ slug: "inactive-parent", name: "Inactive parent", isActive: false });
  await catalogue.adminCategoryCreate({ slug: "active-child-inactive-parent", name: "Active child", parentId: inactiveParent.id });

  const secondCategory = await catalogue.adminCategoryCreate({ slug: "test-category-2", name: "Test category 2", sortOrder: 1 });
  const secondProduct = await catalogue.adminProductCreate({ categoryId: secondCategory.id, slug: "test-product-2", name: "Test product 2" });
  await catalogue.adminProductUpdate(secondProduct.id as string, { name: "Updated product 2", description: "Updated through catalogue service" });
  await catalogue.adminProductStatus(secondProduct.id as string, "published");
  const secondVariant = await catalogue.adminVariantCreate(secondProduct.id as string, { sku: "TEST-PUB-2", size: "S", color: "Blue", priceKobo: 1800 });
  await pool.query("delete from variant_stock where variant_id=$1", [secondVariant.id]);
  await catalogue.adminVariantUpdate(secondVariant.id as string, { onHand: 3 });
  const emptyVariant = await catalogue.adminVariantCreate(productRows[0]!.id, { sku: "TEST-EMPTY-STOCK", size: "M", color: "Blue", priceKobo: 2300 });
  const availableDifferentSize = await catalogue.adminVariantCreate(productRows[0]!.id, { sku: "TEST-L-BLUE", size: "L", color: "Blue", priceKobo: 2600 });
  await catalogue.adminVariantUpdate(availableDifferentSize.id as string, { onHand: 2 });
  await assert.rejects(catalogue.adminVariantCreate(productRows[0]!.id, { sku: "TEST-1", size: "XL", color: "Blue", priceKobo: 2200 }), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
    "duplicate SKU conflicts map to 409");
  await assert.rejects(catalogue.adminVariantCreate(productRows[0]!.id, { sku: "TEST-DUPLICATE-PAIR", size: "M", color: "Black", priceKobo: 2200 }), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
    "duplicate product size/color pairs map to 409");
  await catalogue.adminProductStatus(productRows[0]!.id, "published");
  const draftProduct=await catalogue.adminProductCreate({categoryId:categoryRows[0]!.id,slug:"draft-hidden-product",name:"Draft hidden product"});
  const inactiveProduct=await catalogue.adminProductCreate({categoryId:inactiveParent.id,slug:"inactive-category-product",name:"Inactive category product"});
  await catalogue.adminProductStatus(inactiveProduct.id as string,"published");
  await assert.rejects(catalogue.adminProductCreate({ categoryId: categoryRows[0]!.id, slug: "test-product", name: "Duplicate product" }), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
    "product slug conflicts map to 409");
  await assert.rejects(catalogue.adminProductStatus(productRows[0]!.id, "draft"), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
    "invalid product lifecycle transitions map to 409");
  const categoryPage1 = await catalogue.categoriesPublic({ limit: "1" });
  assert.ok(categoryPage1.nextCursor);
  assert.ok(categoryPage1.nextCursor.length<=512);
  const categoryPage2 = await catalogue.categoriesPublic({ limit: "1", cursor: categoryPage1.nextCursor! });
  assert.equal(categoryPage1.data[0]!.slug === categoryPage2.data[0]!.slug, false);
  const categories = await catalogue.categoriesPublic({ limit: "100" });
  assert.equal(categories.data.find((c) => c.slug === "active-child-inactive-parent")?.parentSlug, null);
  const roundTripNamePages = async (categorySlug: string, name: string, productSlugs: string[]) => {
    const category = await catalogue.adminCategoryCreate({ slug: categorySlug, name: categorySlug });
    for (const slug of productSlugs) {
      const product = await catalogue.adminProductCreate({ categoryId: category.id, slug, name });
      await catalogue.adminProductStatus(product.id as string, "published");
    }
    const visited: string[] = [];
    let cursor: string | undefined;
    let firstCursor: string | undefined;
    for (let index = 0; index < productSlugs.length; index++) {
      const page = await catalogue.productsPublic({
        limit: "1",
        category: categorySlug,
        sort: "name_asc",
        ...(cursor ? { cursor } : {}),
      });
      assert.equal(page.data.length, 1);
      visited.push(String(page.data[0]!.slug));
      if (index < productSlugs.length - 1) {
        assert.ok(page.nextCursor, "every non-final page issues a continuation cursor");
        assert.ok(page.nextCursor.length <= PRODUCT_CURSOR_MAX_LENGTH);
        const payload = JSON.parse(Buffer.from(page.nextCursor, "base64url").toString("utf8")) as { normalizedName: string; slug: string };
        assert.equal(payload.normalizedName, name.toLowerCase());
        assert.equal(payload.slug, productSlugs[index]);
        if (index === 0) firstCursor = page.nextCursor;
        cursor = page.nextCursor;
      } else {
        assert.equal(page.nextCursor, null, "the final boundary has no continuation cursor");
      }
    }
    assert.deepEqual(visited, productSlugs, "each cursor returns the next name/slug boundary exactly once");
    assert.ok(firstCursor);
    return firstCursor;
  };
  const escapedName = "\u0001".repeat(240);
  const maxSlugGroup = ["a", "b", "c"].map((prefix) => prefix.repeat(180));
  assert.equal(escapedName.length, 240);
  assert.ok(maxSlugGroup.every((slug) => slug.length === 180));
  const escapedCursor = await roundTripNamePages("cursor-escaped-name", escapedName, maxSlugGroup);
  assert.ok(escapedCursor.length > 512, "maximum JSON-escaped names and slugs exceed the former cursor limit");
  const accentedName = "é".repeat(240);
  assert.equal([...accentedName].length, 240);
  await roundTripNamePages("cursor-accented-name", accentedName, ["d", "e"].map((prefix) => prefix.repeat(180)));
  const astralName = "😀".repeat(120);
  assert.equal(astralName.length, 240, "120 astral Unicode characters use the maximum 240 UTF-16 code units");
  assert.equal([...astralName].length, 120);
  await roundTripNamePages("cursor-astral-name", astralName, ["f", "g"].map((prefix) => prefix.repeat(180)));
  const productPage1 = await catalogue.productsPublic({ limit: "1", sort: "price_asc" });
  assert.ok(productPage1.nextCursor);
  assert.ok(productPage1.nextCursor.length<=512);
  assert.equal(JSON.parse(Buffer.from(productPage1.nextCursor!,"base64url").toString("utf8")).minPrice,"1800");
  await pool.query("update product_variants set price_kobo=3500 where id=$1", [secondVariant.id]);
  const productPage2 = await catalogue.productsPublic({ limit: "1", sort: "price_asc", cursor: productPage1.nextCursor! });
  assert.equal(productPage2.data[0]!.slug,"test-product",
    "price pagination continues from the observed boundary after its product price changes");
  assert.equal((await catalogue.productsPublic({ size: "M", color: "Blue", inStock: "true" })).data.length, 0,
    "size, color and availability filters must match the same active variant");
  const visibleProduct = await catalogue.productPublic("test-product");
  assert.equal((visibleProduct.variants as Array<{availability:{status:string}}>).some((v) => v.availability.status === "in_stock"), true);
  assert.equal((visibleProduct.variants as Array<{availability:{status:string}}>).some((v) => v.availability.status === "out_of_stock"), true);
  assert.equal((visibleProduct.variants as Array<{id:string;availability:{status:string}}>).find((v)=>v.id===emptyVariant.id)?.availability.status,"out_of_stock");
  const stockBoundaryProduct = await catalogue.adminProductCreate({
    categoryId: categoryRows[0]!.id,
    slug: "cursor-stock-boundary",
    name: "Cursor stock boundary",
  });
  await catalogue.adminProductStatus(stockBoundaryProduct.id as string, "published");
  await pool.query("update products set published_at=now()+interval '1 day' where id=$1", [stockBoundaryProduct.id]);
  const stockBoundaryVariant = await catalogue.adminVariantCreate(stockBoundaryProduct.id as string, {
    sku: "CURSOR-STOCK-BOUNDARY",
    size: "S",
    color: "Test",
    priceKobo: 1000,
  });
  await catalogue.adminVariantUpdate(stockBoundaryVariant.id as string, { onHand: 1 });
  const stockBeforeSellout = (await pool.query<{ on_hand: number; reserved: number }>(
    "select on_hand,reserved from variant_stock where variant_id=$1",
    [stockBoundaryVariant.id],
  )).rows[0]!;
  const stockPage1=await catalogue.productsPublic({limit:"1",sort:"newest",inStock:"true"});
  assert.ok(stockPage1.nextCursor);
  assert.equal(stockPage1.data[0]!.slug, "cursor-stock-boundary", "isolated fixture is the newest in-stock boundary");
  try {
    await pool.query("update variant_stock set on_hand=reserved where variant_id=$1", [stockBoundaryVariant.id]);
    const stockPage2=await catalogue.productsPublic({limit:"1",sort:"newest",inStock:"true",cursor:stockPage1.nextCursor!});
    assert.ok(stockPage2.data.length>0);
    assert.notEqual(stockBoundaryProduct.slug,stockPage2.data[0]!.slug,
      "availability pagination continues after the boundary product sells out");
  } finally {
    await pool.query("update variant_stock set on_hand=$2 where variant_id=$1", [stockBoundaryVariant.id, stockBeforeSellout.on_hand]);
  }
  const stockAfterSellout = (await pool.query<{ on_hand: number; reserved: number }>(
    "select on_hand,reserved from variant_stock where variant_id=$1",
    [stockBoundaryVariant.id],
  )).rows[0]!;
  assert.deepEqual(stockAfterSellout, stockBeforeSellout, "the isolated stock fixture is restored, including reserved quantity");
  await pool.query("insert into products(category_id,slug,name,status,published_at) values($1,'published-without-variants','Published without variants','published',now())", [categoryRows[0]!.id]);
  assert.deepEqual((await catalogue.productPublic("published-without-variants")).variants, []);
  assert.equal((await catalogue.productsPublic({ q: "Published without variants" })).data[0]?.slug, "published-without-variants",
    "list and detail include published products consistently when none of their variants are active");
  assert.equal((await catalogue.productsPublic({q:"Draft hidden product"})).data.length,0);
  await assert.rejects(catalogue.productPublic("draft-hidden-product"),(error:unknown)=>
    typeof error === "object" && error !== null && "getStatus" in error && (error as {getStatus():number}).getStatus()===404);
  await assert.rejects(catalogue.productPublic("inactive-category-product"),(error:unknown)=>
    typeof error === "object" && error !== null && "getStatus" in error && (error as {getStatus():number}).getStatus()===404);
  const adminPage1 = await catalogue.adminProducts({ limit: "1", status: "published" });
  assert.ok(adminPage1.nextCursor);
  assert.ok(adminPage1.nextCursor.length<=512);
  const adminPage2 = await catalogue.adminProducts({ limit: "1", status: "published", cursor: adminPage1.nextCursor! });
  assert.notEqual(adminPage1.data[0]!.slug, adminPage2.data[0]!.slug);
  assert.equal((await catalogue.adminProducts({ status: "draft" })).data.some((p) => p.slug === draftProduct.slug), true);
  const relevanceWithoutQuery=await catalogue.productsPublic({limit:"1",sort:"relevance"});
  assert.equal(JSON.parse(Buffer.from(relevanceWithoutQuery.nextCursor!,"base64url").toString("utf8")).sort,"newest",
    "relevance without q normalizes consistently to newest order");
  const relevanceWithoutQueryPage2=await catalogue.productsPublic({limit:"1",sort:"relevance",cursor:relevanceWithoutQuery.nextCursor!});
  assert.notEqual(relevanceWithoutQuery.data[0]!.slug,relevanceWithoutQueryPage2.data[0]!.slug,
    "relevance without q uses the same null-safe newest keyset on the second page");
  await assert.rejects(catalogue.adminProductCreate({categoryId:"00000000-0000-4000-8000-000000000099",slug:"missing-category-product",name:"Missing category"}), (error:unknown)=>
    typeof error === "object" && error !== null && "getStatus" in error && (error as {getStatus():number}).getStatus()===400,
    "missing product category references map to 400");
  await assert.rejects(catalogue.adminVariantCreate("00000000-0000-4000-8000-000000000099",{sku:"MISSING-PRODUCT",size:"S",color:"Black",priceKobo:100}), (error:unknown)=>
    typeof error === "object" && error !== null && "getStatus" in error && (error as {getStatus():number}).getStatus()===404,
    "missing variant product references return 404");

  const { rows: checkoutRows } = await pool.query<{ id: string }>(
    "insert into checkout_attempts (idempotency_key, status, policy_version_id, product_total_kobo) values ('schema-test-checkout', 'priced', $1, 2500) returning id",
    [policyId],
  );
  const { rows: orderRows } = await pool.query<{ id: string }>(
    "insert into orders (checkout_attempt_id, order_reference, customer_name, customer_email, customer_phone, delivery_address, product_total_kobo, accepted_policy_version_id, accepted_policy_content, policy_accepted_at) values ($1, 'TEST-ORDER-1', 'Test buyer', 'buyer@example.invalid', '+2340000000000', '{}'::jsonb, 2500, $2, 'test policy', now()) returning id",
    [checkoutRows[0]!.id, policyId],
  );
  const { rows: itemRows } = await pool.query<{ id: string }>(
    "insert into order_items (order_id, product_id, variant_id, product_name_snapshot, sku_snapshot, size_snapshot, color_snapshot, unit_price_kobo, quantity, line_total_kobo) values ($1, $2, $3, 'Test product', 'TEST-1', 'M', 'Black', 2500, 1, 2500) returning id",
    [orderRows[0]!.id, productRows[0]!.id, variantRows[0]!.id],
  );
  const { rows: archivedItemRows }=await pool.query<{id:string}>(
    "insert into order_items(order_id,product_id,variant_id,product_name_snapshot,sku_snapshot,size_snapshot,color_snapshot,unit_price_kobo,quantity,line_total_kobo) values($1,$2,$3,'Archived product','TEST-PUB-2','S','Blue',1800,1,1800) returning id",
    [orderRows[0]!.id,secondProduct.id,secondVariant.id],
  );
  const historicalBeforeArchive=(await pool.query("select product_id,variant_id,product_name_snapshot,sku_snapshot,size_snapshot,color_snapshot,unit_price_kobo from order_items where id=$1",[archivedItemRows[0]!.id])).rows[0];
  await catalogue.adminProductStatus(secondProduct.id as string, "archived");
  assert.equal((await catalogue.productPublic("test-product-2").catch(() => null)), null, "archived products are hidden publicly");
  const historicalAfterArchive=(await pool.query("select product_id,variant_id,product_name_snapshot,sku_snapshot,size_snapshot,color_snapshot,unit_price_kobo from order_items where id=$1",[archivedItemRows[0]!.id])).rows[0];
  assert.deepEqual(historicalAfterArchive,historicalBeforeArchive,"archiving a product preserves historical order item references and snapshots");
  await assert.rejects(
    pool.query("update order_items set product_name_snapshot = 'changed' where id = $1", [itemRows[0]!.id]),
    { code: "55000" },
    "order item snapshots must be immutable",
  );
  const reservationsAfterCatalogue = (await pool.query("select * from stock_reservations order by id")).rows;
  assert.deepEqual(reservationsAfterCatalogue,reservationsBeforeCatalogue,
    "catalogue management must preserve every stock reservation field and row identity");
  await assert.rejects(
    pool.query("update policy_versions set content = 'changed' where id = $1", [policyId]),
    { code: "55000" },
    "published policies must be immutable",
  );
  await assert.rejects(
    pool.query("insert into provider_webhook_events (provider, provider_event_id, event_type, payload_sha256, processing_status) values ('bachs', 'unverified-test-event', 'payment.succeeded', $1, 'processed')", ["c".repeat(64)]),
    { code: "23514" },
    "a webhook cannot be marked processed before signature verification",
  );
  const { rows: secondVariantRows } = await pool.query<{ id: string }>(
    "insert into product_variants (product_id, sku, size, color, price_kobo) values ($1, 'TEST-2', 'XL', 'Blue', 2500) returning id",
    [productRows[0]!.id],
  );
  await assert.rejects(
    pool.query("insert into order_items (order_id, product_id, variant_id, product_name_snapshot, sku_snapshot, size_snapshot, color_snapshot, unit_price_kobo, quantity, line_total_kobo) values ($1, $2, $3, 'Test product', 'TEST-2', 'XL', 'Blue', 2500, 2, 2500)", [orderRows[0]!.id, productRows[0]!.id, secondVariantRows[0]!.id]),
    { code: "23514" },
    "line totals must equal unit price times quantity",
  );
  await assert.rejects(
    pool.query("insert into payment_attempts (order_id, idempotency_key, provider, status, amount_kobo, order_currency) values ($1, 'invalid-provider-tuple', 'bachs', 'pending', 2500, 'NGN')", [orderRows[0]!.id]),
    { code: "23514" },
    "provider settlement metadata must be complete",
  );
  const previousDatabaseUrl=process.env.DATABASE_URL;
  process.env.DATABASE_URL=connectionString;
  await pool.query("insert into policy_drafts(id, content) values (1, 'Draft-only policy text')");
  const api=await createApiApplication(AppModule);
  try {
    await api.listen(0,"127.0.0.1");
    const address=api.getHttpServer().address() as AddressInfo;
    const base=`http://127.0.0.1:${address.port}`;
    const policyResponse = await fetch(`${base}/v1/policies/current`);
    assert.equal(policyResponse.status, 200, "active published policy is publicly readable without an admin session");
    const policyPayload = await policyResponse.json() as { data: Record<string, unknown> };
    assert.deepEqual(Object.keys(policyPayload.data).sort(), ["content", "publishedAt", "version", "versionId"]);
    assert.equal(policyPayload.data.version, 1);
    assert.equal(policyPayload.data.versionId, policyId);
    assert.equal(policyPayload.data.content, approvedPolicyContent.replace(/\r\n/g, "\n"));
    assert.notEqual(policyPayload.data.content, "Draft-only policy text");
    await pool.query("delete from active_policy where id = 1");
    assert.equal((await fetch(`${base}/v1/policies/current`)).status, 404,
      "public policy retrieval fails safely before initial activation");
    await pool.query("insert into active_policy(id, policy_version_id) values (1, $1)", [policyId]);
    const categoriesResponse=await fetch(`${base}/v1/catalog/categories?limit=1`);
    assert.equal(categoriesResponse.status,200);
    const categoriesPayload=await categoriesResponse.json() as {data:Array<Record<string,unknown>>;meta:{nextCursor:string|null}};
    assert.equal(categoriesPayload.data.length,1);
    assert.deepEqual(Object.keys(categoriesPayload.data[0]!).sort(),["description","name","parentSlug","slug"]);
    const productsResponse=await fetch(`${base}/v1/catalog/products?q=Test&limit=10`);
    assert.equal(productsResponse.status,200);
    const productsPayload=await productsResponse.json() as {data:Array<Record<string,unknown>>;meta:{nextCursor:string|null}};
    assert.ok(productsPayload.data.some((product)=>product.slug==="test-product"));
    const detailResponse=await fetch(`${base}/v1/catalog/products/test-product`);
    assert.equal(detailResponse.status,200);
    const detailPayload=await detailResponse.json() as {data:Record<string,unknown>};
    assert.deepEqual(Object.keys(detailPayload.data).sort(),["category","description","images","name","slug","variants"]);
    const publicVariant=(detailPayload.data.variants as Array<Record<string,unknown>>)[0]!;
    assert.deepEqual(Object.keys(publicVariant).sort(),["availability","color","id","price","size"]);
    assert.deepEqual(Object.keys(publicVariant.price as Record<string,unknown>).sort(),["amountKobo","currency"]);
    assert.deepEqual(Object.keys(publicVariant.availability as Record<string,unknown>),["status"]);
    assert.equal((await fetch(`${base}/v1/admin/catalog/products`)).status,401);
  } finally {
    await api.close();
    if(previousDatabaseUrl===undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL=previousDatabaseUrl;
  }
  const tokenClient = await pool.connect();
  try {
    await tokenClient.query("SET TIME ZONE 'America/New_York'");
    const { rows: tokenRows } = await tokenClient.query<{ id: string; issued_at: Date; expires_at: Date; lifetime_seconds: string }>(
      "insert into guest_order_tokens (order_id, token_hash, issued_at) values ($1, $2, '2026-03-01 12:00:00-05') returning id, issued_at, expires_at, extract(epoch from expires_at - issued_at)::text as lifetime_seconds",
      [orderRows[0]!.id, "b".repeat(64)],
    );
    assert.equal(Number(tokenRows[0]!.lifetime_seconds), 7_776_000, "guest tokens must expire after exactly 2,160 elapsed hours across DST");

    await tokenClient.query("SET TIME ZONE 'Asia/Tokyo'");
    await tokenClient.query("update guest_order_tokens set revoked_at = now() where id = $1", [tokenRows[0]!.id]);
    await assert.rejects(
      tokenClient.query("update guest_order_tokens set expires_at = issued_at + interval '89 days' where id = $1", [tokenRows[0]!.id]),
      { code: "23514" },
      "guest token expiry constraint must reject a shortened lifetime under another session timezone",
    );
  } finally {
    tokenClient.release();
  }

  await context.test("variant reservations are transaction-safe and lifecycle transitions are idempotent", async (t) => {
    const inventory = new InventoryReservationService(drizzle(pool, { schema: commerceSchema }));
    const makeFixture = async (slug: string, stock: number[]) => {
      const { rows: categories } = await pool.query<{ id: string }>(
        "insert into product_categories (slug, name) values ($1, $2) returning id",
        [`inventory-${slug}`, `Inventory ${slug}`],
      );
      const { rows: products } = await pool.query<{ id: string }>(
        "insert into products (category_id, slug, name, status, published_at) values ($1, $2, $3, 'published', now()) returning id",
        [categories[0]!.id, `inventory-${slug}`, `Inventory ${slug}`],
      );
      const variantIds: string[] = [];
      for (let index = 0; index < stock.length; index += 1) {
        const { rows: variants } = await pool.query<{ id: string }>(
          "insert into product_variants (product_id, sku, size, color, price_kobo) values ($1, $2, $3, 'Black', 2500) returning id",
          [products[0]!.id, `INV-${slug}-${index}`, `S${index}`],
        );
        variantIds.push(variants[0]!.id);
        await pool.query("insert into variant_stock (variant_id, on_hand, reserved) values ($1, $2, 0)", [variants[0]!.id, stock[index]]);
      }
      return { categoryId: categories[0]!.id, productId: products[0]!.id, variantIds };
    };
    const makeAttempt = async (status = "priced") => {
      const { rows } = await pool.query<{ id: string }>(
        "insert into checkout_attempts (idempotency_key, status, policy_version_id, product_total_kobo) values ($1, $2, $3, 2500) returning id",
        [`inventory-${randomUUID()}`, status, policyId],
      );
      return rows[0]!.id;
    };
    const makeOrder = async (checkoutAttemptId: string, orderStatus = "pending_payment", amountKobo = 2500) => {
      const { rows } = await pool.query<{ id: string }>(
        `insert into orders (checkout_attempt_id, order_reference, order_status, customer_name, customer_email, customer_phone,
          delivery_address, product_total_kobo, accepted_policy_version_id, accepted_policy_content, policy_accepted_at)
         values ($1, $2, $3, 'Test Customer', 'inventory@example.invalid', '+2348000000000', '{"city":"Lagos"}', $4, $5, 'test policy', now()) returning id`,
        [checkoutAttemptId, `INV-${randomUUID()}`, orderStatus, amountKobo, policyId],
      );
      return rows[0]!.id;
    };
    const makePaymentAttempt = async (orderId: string, status: string, initiated = true) => {
      const providerEvidenceId = randomUUID().replaceAll("-", "");
      const { rows } = await pool.query<{ id: string }>(
        `insert into payment_attempts (order_id, idempotency_key, provider, status, amount_kobo, provider_amount, provider_currency,
          provider_amount_unit, initiated_at, confirmed_at, provider_reference, provider_session_id, provider_amount_paid)
         values ($1, $2, 'bachs', $3, 2500, '25.00', 'NGN', 'major', case when $4 then now() else null end,
          case when $5 then now() else null end,case when $5 then $6 else null end,case when $5 then $7 else null end,
          case when $5 then '25.00' else null end) returning id`,
        [orderId, `inv-payment-${randomUUID()}`, status, initiated, status === "succeeded", `ch_test_${providerEvidenceId}`, `chk_test_${providerEvidenceId}`],
      );
      return rows[0]!.id;
    };
    const holdStockRows = async (variantIds: string[]): Promise<PoolClient> => {
      const client = await pool.connect();
      try {
        await client.query("begin");
        await client.query("select variant_id from variant_stock where variant_id = any($1::uuid[]) order by variant_id for update", [variantIds]);
        return client;
      } catch (error) {
        client.release();
        throw error;
      }
    };
    const stockState = async (variantId: string) => {
      const { rows } = await pool.query<{ on_hand: number; reserved: number }>(
        "select on_hand, reserved from variant_stock where variant_id = $1", [variantId],
      );
      return rows[0]!;
    };
    const statusCode = (error: unknown) =>
      typeof error === "object" && error !== null && "getStatus" in error && typeof (error as { getStatus?: unknown }).getStatus === "function"
        ? (error as { getStatus(): number }).getStatus()
        : null;
    const assertConflict = async (promise: Promise<unknown>, message: string) => {
      await assert.rejects(promise, (error: unknown) => statusCode(error) === 409, message);
    };

    await t.test("overlapping checkouts competing for the last unit allocate exactly one reservation", async () => {
      const fixture = await makeFixture("last-unit", [1]);
      const attempts = await Promise.all([makeAttempt(), makeAttempt()]);
      const blocker = await holdStockRows(fixture.variantIds);
      const pending = attempts.map((checkoutAttemptId) => inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]));
      try {
        await waitForLockWaiters(pool, 2, "from variant_stock where variant_id");
      } finally {
        await blocker.query("commit");
        blocker.release();
      }
      const results = await Promise.allSettled(pending);
      assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
      assert.equal(results.filter((result) => result.status === "rejected" && statusCode(result.reason) === 409).length, 1);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 1, reserved: 1 });
      assert.equal(Number((await pool.query("select count(*)::int as count from stock_reservations where variant_id=$1 and status='active'", [fixture.variantIds[0]!])).rows[0]!.count), 1);
      const winner = results.find((result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof inventory.reserve>>> => result.status === "fulfilled")!;
      const winnerIndex = results.indexOf(winner);
      assert.equal((await inventory.reserve(attempts[winnerIndex]!, [{ variantId: fixture.variantIds[0]!, quantity: 1 }])).length, 1,
        "an exact cart retry returns the persisted reservation");
      await assertConflict(inventory.reserve(attempts[winnerIndex]!, [{ variantId: fixture.variantIds[0]!, quantity: 2 }]),
        "a changed cart cannot reuse the checkout attempt");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 1, reserved: 1 });
    });

    await t.test("concurrent exact replays for one checkout return the same reservation once", async () => {
      const fixture = await makeFixture("same-checkout-replay", [2]);
      const checkoutAttemptId = await makeAttempt();
      const blocker = await pool.connect();
      await blocker.query("begin");
      await blocker.query("select id from checkout_attempts where id=$1 for update", [checkoutAttemptId]);
      const pending = [0, 1].map(() => inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]));
      try {
        await waitForLockWaiters(pool, 2, "from checkout_attempts where id");
      } finally {
        await blocker.query("commit");
        blocker.release();
      }
      const [first, second] = await Promise.all(pending);
      assert.equal(first[0]!.id, second[0]!.id);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 2, reserved: 1 });
      assert.equal(Number((await pool.query("select count(*)::int as count from stock_reservations where checkout_attempt_id=$1", [checkoutAttemptId])).rows[0]!.count), 1);
    });

    await t.test("nonexistent and inactive catalogue rows cannot be reserved", async () => {
      const missingFixture = await makeFixture("missing-variant", [1]);
      const missingAttempt = await makeAttempt();
      await assertConflict(inventory.reserve(missingAttempt, [{ variantId: "00000000-0000-4000-8000-000000000099", quantity: 1 }]),
        "a nonexistent variant is not reservable");

      const inactiveVariant = await makeFixture("inactive-variant", [1]);
      await pool.query("update product_variants set is_active=false where id=$1", [inactiveVariant.variantIds[0]!]);
      await assertConflict(inventory.reserve(await makeAttempt(), [{ variantId: inactiveVariant.variantIds[0]!, quantity: 1 }]),
        "inactive variants are not reservable");

      const archivedProduct = await makeFixture("archived-product", [1]);
      await pool.query("update products set status='archived' where id=$1", [archivedProduct.productId]);
      await assertConflict(inventory.reserve(await makeAttempt(), [{ variantId: archivedProduct.variantIds[0]!, quantity: 1 }]),
        "variants of archived products are not reservable");

      const inactiveCategory = await makeFixture("inactive-category", [1]);
      await pool.query("update product_categories set is_active=false where id=$1", [inactiveCategory.categoryId]);
      await assertConflict(inventory.reserve(await makeAttempt(), [{ variantId: inactiveCategory.variantIds[0]!, quantity: 1 }]),
        "variants in inactive categories are not reservable");
      assert.deepEqual(await stockState(missingFixture.variantIds[0]!), { on_hand: 1, reserved: 0 });
      assert.deepEqual(await stockState(inactiveVariant.variantIds[0]!), { on_hand: 1, reserved: 0 });
      assert.deepEqual(await stockState(archivedProduct.variantIds[0]!), { on_hand: 1, reserved: 0 });
      assert.deepEqual(await stockState(inactiveCategory.variantIds[0]!), { on_hand: 1, reserved: 0 });
    });

    await t.test("a caller-owned transaction rolls back order, stock and audit together", async () => {
      const fixture = await makeFixture("composed-transaction", [2]);
      const checkoutAttemptId = await makeAttempt();
      const composedDatabase = drizzle(pool, { schema: commerceSchema });
      const createOrderAndReserve = async (abort: boolean) => composedDatabase.transaction(async (tx) => {
        await inventory.lockCheckoutAttemptForUpdate(tx, checkoutAttemptId);
        const { rows } = await tx.execute(sql`
          insert into orders (checkout_attempt_id,order_reference,customer_name,customer_email,customer_phone,delivery_address,
            product_total_kobo,accepted_policy_version_id,accepted_policy_content,policy_accepted_at)
          values (${checkoutAttemptId},${`INV-${randomUUID()}`},'Test Customer','composed@example.invalid','+2348000000000',
            '{"city":"Lagos"}',2500,${policyId},'test policy',now()) returning id`);
        const orderId = (rows[0] as { id: string }).id;
        const reservations = await inventory.reserveInTransaction(
          tx, checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }], orderId,
        );
        if (abort) throw new Error("rollback composed checkout");
        return reservations;
      });

      await assert.rejects(createOrderAndReserve(true), /rollback composed checkout/);
      assert.equal(Number((await pool.query("select count(*)::int as count from orders where checkout_attempt_id=$1", [checkoutAttemptId])).rows[0]!.count), 0);
      assert.equal(Number((await pool.query("select count(*)::int as count from stock_reservations where checkout_attempt_id=$1", [checkoutAttemptId])).rows[0]!.count), 0);
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_id=$1 and action='inventory.reservations_reserved'", [checkoutAttemptId])).rows[0]!.count), 0);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 2, reserved: 0 });

      const created = await createOrderAndReserve(false);
      assert.equal(created[0]!.orderId, (await pool.query("select id from orders where checkout_attempt_id=$1", [checkoutAttemptId])).rows[0]!.id);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 2, reserved: 1 });
    });

    await t.test("caller-owned retries cannot attach new orders to terminal or failed checkout reservations", async () => {
      const fixture = await makeFixture("terminal-order-link", [3]);
      const expiredCheckout = await makeAttempt();
      const initial = await inventory.reserve(expiredCheckout, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]);
      await pool.query("update checkout_attempts set status='expired',expires_at=clock_timestamp()-interval '1 second' where id=$1", [expiredCheckout]);
      await inventory.releaseAfterProviderExpiry(expiredCheckout, { confirmedAt: new Date(), paymentAttemptIds: [] });
      const lateOrderId = await makeOrder(expiredCheckout);
      const composedDatabase = drizzle(pool, { schema: commerceSchema });
      await assertConflict(composedDatabase.transaction(async (tx) => {
        await inventory.lockCheckoutAttemptForUpdate(tx, expiredCheckout);
        return inventory.reserveInTransaction(tx, expiredCheckout, [{ variantId: fixture.variantIds[0]!, quantity: 1 }], lateOrderId);
      }), "released reservations cannot be attached to a new order");
      assert.equal((await pool.query("select order_id,status from stock_reservations where id=$1", [initial[0]!.id])).rows[0]!.order_id, null);
      assert.equal((await inventory.reserve(expiredCheckout, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]))[0]!.status, "released",
        "read-only exact retries may still return terminal reservation rows");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 3, reserved: 0 });

      const failedCheckout = await makeAttempt();
      await inventory.reserve(failedCheckout, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]);
      await pool.query("update checkout_attempts set status='failed' where id=$1", [failedCheckout]);
      const prematureOrderId = await makeOrder(failedCheckout);
      await assertConflict(composedDatabase.transaction(async (tx) => {
        await inventory.lockCheckoutAttemptForUpdate(tx, failedCheckout);
        return inventory.reserveInTransaction(tx, failedCheckout, [{ variantId: fixture.variantIds[0]!, quantity: 1 }], prematureOrderId);
      }), "a failed checkout cannot acquire an order link through an exact cart retry");
      assert.equal((await pool.query("select order_id,status from stock_reservations where checkout_attempt_id=$1", [failedCheckout])).rows[0]!.order_id, null);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 3, reserved: 1 });
    });

    await t.test("many overlapping reservations never exceed available stock", async () => {
      const fixture = await makeFixture("many", [5]);
      const attempts = await Promise.all(Array.from({ length: 12 }, () => makeAttempt()));
      const blocker = await holdStockRows(fixture.variantIds);
      const pending = attempts.map((checkoutAttemptId) => inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]));
      try {
        await waitForLockWaiters(pool, 12, "from variant_stock where variant_id");
      } finally {
        await blocker.query("commit");
        blocker.release();
      }
      const results = await Promise.allSettled(pending);
      assert.equal(results.filter((result) => result.status === "fulfilled").length, 5);
      assert.equal(results.filter((result) => result.status === "rejected" && statusCode(result.reason) === 409).length, 7);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 5, reserved: 5 });
      assert.equal(Number((await pool.query("select count(*)::int as count from stock_reservations where variant_id=$1 and status='active'", [fixture.variantIds[0]!])).rows[0]!.count), 5);
    });

    await t.test("multi-variant reserve rolls back all stock when any line is unavailable", async () => {
      const fixture = await makeFixture("atomic", [4, 0]);
      const checkoutAttemptId = await makeAttempt();
      await assertConflict(inventory.reserve(checkoutAttemptId, [
        { variantId: fixture.variantIds[0]!, quantity: 2 },
        { variantId: fixture.variantIds[1]!, quantity: 1 },
      ]), "the unavailable second variant rejects the whole reservation");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 4, reserved: 0 });
      assert.deepEqual(await stockState(fixture.variantIds[1]!), { on_hand: 0, reserved: 0 });
      assert.equal(Number((await pool.query("select count(*)::int as count from stock_reservations where checkout_attempt_id=$1", [checkoutAttemptId])).rows[0]!.count), 0);
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_id=$1 and action='inventory.reservations_reserved'", [checkoutAttemptId])).rows[0]!.count), 0,
        "a rolled-back reservation must not leave an audit row");
      await pool.query("update variant_stock set on_hand=1 where variant_id=$1", [fixture.variantIds[1]!]);
      const recovered = await inventory.reserve(checkoutAttemptId, [
        { variantId: fixture.variantIds[0]!, quantity: 2 },
        { variantId: fixture.variantIds[1]!, quantity: 1 },
      ]);
      assert.equal(recovered.length, 2, "a rolled-back all-or-nothing request can safely retry with the same checkout attempt");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 4, reserved: 2 });
      assert.deepEqual(await stockState(fixture.variantIds[1]!), { on_hand: 1, reserved: 1 });
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_id=$1 and action='inventory.reservations_reserved'", [checkoutAttemptId])).rows[0]!.count), 1,
        "a successful retry writes one reserve transition audit");
    });

    await t.test("reversed cart ordering completes without deadlock and reserves both variants", async () => {
      const fixture = await makeFixture("reversed", [2, 2]);
      const attempts = await Promise.all([makeAttempt(), makeAttempt()]);
      const ordered = [...fixture.variantIds].sort();
      const blocker = await holdStockRows(ordered);
      const pending = [
        inventory.reserve(attempts[0]!, [{ variantId: fixture.variantIds[0]!, quantity: 1 }, { variantId: fixture.variantIds[1]!, quantity: 1 }]),
        inventory.reserve(attempts[1]!, [{ variantId: fixture.variantIds[1]!, quantity: 1 }, { variantId: fixture.variantIds[0]!, quantity: 1 }]),
      ];
      try {
        await waitForLockWaiters(pool, 2, "from variant_stock where variant_id");
      } finally {
        await blocker.query("commit");
        blocker.release();
      }
      const results = await Promise.all(pending);
      assert.equal(results[0]!.length, 2);
      assert.equal(results[1]!.length, 2);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 2, reserved: 2 });
      assert.deepEqual(await stockState(fixture.variantIds[1]!), { on_hand: 2, reserved: 2 });
    });

    await t.test("reservation and owner stock adjustment serialize against the same variant", async () => {
      const fixture = await makeFixture("owner-race", [1]);
      const checkoutAttemptId = await makeAttempt();
      const blocker = await pool.connect();
      await blocker.query("begin");
      await blocker.query("select id from product_variants where id=$1 for update", [fixture.variantIds[0]!]);
      const pending = [
        inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]),
        catalogue.adminVariantUpdate(fixture.variantIds[0]!, { onHand: 0 }),
      ];
      try {
        await waitForLockWaiters(pool, 2, "product_variants where id");
      } finally {
        await blocker.query("commit");
        blocker.release();
      }
      const results = await Promise.allSettled(pending);
      assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
      assert.equal(results.filter((result) => result.status === "rejected" && statusCode(result.reason) === 409).length, 1);
      const stock = await stockState(fixture.variantIds[0]!);
      assert.ok(stock.reserved <= stock.on_hand);
      assert.ok((stock.on_hand === 1 && stock.reserved === 1) || (stock.on_hand === 0 && stock.reserved === 0));
    });

    await t.test("expiry requires a due database expiry and complete closure evidence", async () => {
      const fixture = await makeFixture("expiry", [3]);
      const checkoutAttemptId = await makeAttempt();
      await inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 2 }]);
      await pool.query("update checkout_attempts set status='expired' where id=$1", [checkoutAttemptId]);
      await assertConflict(inventory.releaseAfterProviderExpiry(checkoutAttemptId, {
        confirmedAt: new Date(), paymentAttemptIds: ["00000000-0000-4000-8000-000000000099"],
      }), "expiry evidence must cover the complete current payment-attempt set");
      await assertConflict(inventory.releaseAfterProviderExpiry(checkoutAttemptId, { confirmedAt: new Date(), paymentAttemptIds: [] }),
        "expired status without a stored expiry timestamp cannot release reserved stock");
      await pool.query("update checkout_attempts set expires_at=clock_timestamp()+interval '1 minute' where id=$1", [checkoutAttemptId]);
      await assertConflict(inventory.releaseAfterProviderExpiry(checkoutAttemptId, { confirmedAt: new Date(), paymentAttemptIds: [] }),
        "a future checkout expiry cannot release reserved stock");
      await pool.query("update checkout_attempts set expires_at=clock_timestamp()-interval '1 second' where id=$1", [checkoutAttemptId]);
      const released = await inventory.releaseAfterProviderExpiry(checkoutAttemptId, { confirmedAt: new Date(), paymentAttemptIds: [] });
      assert.equal(released[0]!.status, "released");
      assert.ok(released[0]!.providerExpiryConfirmedAt);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 3, reserved: 0 });
      await inventory.releaseAfterProviderExpiry(checkoutAttemptId, { confirmedAt: new Date(), paymentAttemptIds: [] });
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 3, reserved: 0 });
      assert.equal((await inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 2 }]))[0]!.status, "released",
        "an exact terminal replay must not reopen released stock");
    });

    await t.test("a retryable PostgreSQL serialization error rolls back stock and retries the whole reservation", async () => {
      const fixture = await makeFixture("retryable-sqlstate", [2]);
      const checkoutAttemptId = await makeAttempt();
      const suffix = randomUUID().replaceAll("-", "");
      const sequenceName = `cod390_retry_seq_${suffix}`;
      const functionName = `cod390_retry_fn_${suffix}`;
      const triggerName = `cod390_retry_trigger_${suffix}`;
      try {
        await pool.query(`create sequence ${sequenceName} start 1`);
        await pool.query(`create function ${functionName}() returns trigger language plpgsql as $$
          begin
            if nextval('${sequenceName}') = 1 then
              raise exception 'injected retryable serialization failure' using errcode = '40001';
            end if;
            return new;
          end
        $$`);
        await pool.query(`create trigger ${triggerName} before insert on stock_reservations
          for each row execute function ${functionName}()`);

        const reserved = await inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]);
        assert.equal(reserved.length, 1);
        assert.equal(reserved[0]!.status, "active");
        assert.equal((await pool.query(`select last_value from ${sequenceName}`)).rows[0]!.last_value, "2",
          "the first trigger invocation must raise 40001 and force a whole-transaction retry");
        assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 2, reserved: 1 },
          "the first attempt's stock update must roll back before the outer transaction retries");
        assert.equal(Number((await pool.query("select count(*)::int as count from stock_reservations where checkout_attempt_id=$1", [checkoutAttemptId])).rows[0]!.count), 1);
        assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_id=$1 and action='inventory.reservations_reserved'", [checkoutAttemptId])).rows[0]!.count), 1);
      } finally {
        await pool.query(`drop trigger if exists ${triggerName} on stock_reservations`);
        await pool.query(`drop function if exists ${functionName}()`);
        await pool.query(`drop sequence if exists ${sequenceName}`);
      }
    });

    await t.test("concurrent provider-expiry workers release a due checkout once", async () => {
      const fixture = await makeFixture("expiry-workers", [2]);
      const checkoutAttemptId = await makeAttempt();
      const reservation = (await inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]))[0]!;
      await pool.query("update checkout_attempts set status='expired',expires_at=clock_timestamp()-interval '1 second' where id=$1", [checkoutAttemptId]);

      const blocker = await pool.connect();
      await blocker.query("begin");
      await blocker.query("select id from checkout_attempts where id=$1 for update", [checkoutAttemptId]);
      const pending = [
        inventory.releaseAfterProviderExpiry(checkoutAttemptId, { confirmedAt: new Date(), paymentAttemptIds: [] }),
        inventory.releaseAfterProviderExpiry(checkoutAttemptId, { confirmedAt: new Date(), paymentAttemptIds: [] }),
      ];
      try {
        await waitForLockWaiters(pool, 2, "from checkout_attempts where id");
      } finally {
        await blocker.query("commit");
        blocker.release();
      }
      const [first, second] = await Promise.all(pending);
      assert.equal(first[0]!.id, reservation.id);
      assert.equal(second[0]!.id, reservation.id);
      assert.equal(first[0]!.status, "released");
      assert.equal(second[0]!.status, "released");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 2, reserved: 0 });
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_id=$1 and action='inventory.reservations_released'", [checkoutAttemptId])).rows[0]!.count), 1);
    });

    await t.test("a late successful payment cannot consume or reopen an already released reservation", async () => {
      const fixture = await makeFixture("late-payment-after-release", [1]);
      const checkoutAttemptId = await makeAttempt();
      const reservation = (await inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]))[0]!;
      await pool.query("update checkout_attempts set status='ordered' where id=$1", [checkoutAttemptId]);
      const orderId = await makeOrder(checkoutAttemptId);
      const paymentAttemptId = await makePaymentAttempt(orderId, "failed");
      await pool.query("update checkout_attempts set status='expired',expires_at=clock_timestamp()-interval '1 second' where id=$1", [checkoutAttemptId]);

      const released = await inventory.releaseAfterProviderExpiry(checkoutAttemptId, {
        confirmedAt: new Date(), paymentAttemptIds: [paymentAttemptId],
      });
      assert.equal(released[0]!.status, "released");
      await pool.query("update payment_attempts set status='succeeded',confirmed_at=clock_timestamp(),provider_reference='ch_late_inventory',provider_session_id='chk_late_inventory',provider_amount_paid='25.00' where id=$1", [paymentAttemptId]);

      await assertConflict(inventory.consume(paymentAttemptId), "a late success must not implicitly re-reserve released stock");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 1, reserved: 0 });
      assert.deepEqual((await pool.query("select id,status from stock_reservations where checkout_attempt_id=$1", [checkoutAttemptId])).rows[0],
        { id: reservation.id, status: "released" });
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_id=$1 and action='inventory.reservations_consumed'", [checkoutAttemptId])).rows[0]!.count), 0);
    });

    await t.test("checkout failure releases only before provider initiation and preserves unrelated reservations", async () => {
      const fixture = await makeFixture("pre-provider-release", [3]);
      const attempts = await Promise.all([makeAttempt(), makeAttempt()]);
      await inventory.reserve(attempts[0]!, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]);
      const unrelated = (await inventory.reserve(attempts[1]!, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]))[0]!;
      await pool.query("update checkout_attempts set status='failed' where id=$1", [attempts[0]!]);
      const released = await inventory.releaseAfterCheckoutFailure(attempts[0]!);
      assert.equal(released[0]!.status, "released");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 3, reserved: 1 });
      assert.deepEqual((await pool.query("select id,status,quantity from stock_reservations where id=$1", [unrelated.id])).rows[0],
        { id: unrelated.id, status: "active", quantity: 1 });
      await inventory.releaseAfterCheckoutFailure(attempts[0]!);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 3, reserved: 1 });
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_id=$1 and action='inventory.reservations_released'", [attempts[0]!])).rows[0]!.count), 1,
        "idempotent release records only one state transition");

      const initiated = await makeAttempt();
      await inventory.reserve(initiated, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]);
      await pool.query("update checkout_attempts set status='failed' where id=$1", [initiated]);
      const orderId = await makeOrder(initiated);
      await makePaymentAttempt(orderId, "created", true);
      await assertConflict(inventory.releaseAfterCheckoutFailure(initiated), "an initiated provider attempt cannot use pre-provider release");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 3, reserved: 2 });
    });

    await t.test("payment failure and cancellation require safe persisted terminal state", async () => {
      const fixture = await makeFixture("payment-failure", [4]);
      const failedCheckout = await makeAttempt();
      await inventory.reserve(failedCheckout, [{ variantId: fixture.variantIds[0]!, quantity: 2 }]);
      await pool.query("update checkout_attempts set status='ordered' where id=$1", [failedCheckout]);
      const failedOrder = await makeOrder(failedCheckout);
      const failedPayment = await makePaymentAttempt(failedOrder, "failed");
      await assertConflict(inventory.releaseAfterPaymentFailure(failedCheckout, { confirmedAt: new Date(), paymentAttemptIds: [] }),
        "closure evidence must cover every attempt");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 4, reserved: 2 });
      await inventory.releaseAfterPaymentFailure(failedCheckout, { confirmedAt: new Date(), paymentAttemptIds: [failedPayment] });
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 4, reserved: 0 });

      const heldCheckout = await makeAttempt();
      await inventory.reserve(heldCheckout, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]);
      await pool.query("update checkout_attempts set status='ordered' where id=$1", [heldCheckout]);
      const heldOrder = await makeOrder(heldCheckout);
      const heldPayment = await makePaymentAttempt(heldOrder, "on_hold");
      await assertConflict(inventory.releaseAfterPaymentFailure(heldCheckout, { confirmedAt: new Date(), paymentAttemptIds: [heldPayment] }),
        "manual reconciliation holds must retain reserved stock");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 4, reserved: 1 });

      const cancelledCheckout = await makeAttempt();
      await inventory.reserve(cancelledCheckout, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]);
      await pool.query("update checkout_attempts set status='ordered' where id=$1", [cancelledCheckout]);
      await makeOrder(cancelledCheckout, "cancelled");
      await inventory.releaseAfterCancellation(cancelledCheckout);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 4, reserved: 1 });
    });

    await t.test("consumption requires a confirmed successful payment, decrements physical stock once, and cannot be released", async () => {
      const fixture = await makeFixture("consume", [5]);
      const checkoutAttemptId = await makeAttempt();
      await inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 2 }]);
      await pool.query("update checkout_attempts set status='ordered' where id=$1", [checkoutAttemptId]);
      const { rows: orders } = await pool.query<{ id: string }>(
        `insert into orders (checkout_attempt_id, order_reference, order_status, customer_name, customer_email, customer_phone,
          delivery_address, product_total_kobo, accepted_policy_version_id, accepted_policy_content, policy_accepted_at)
         values ($1, $2, 'paid', 'Test Customer', 'inventory@example.invalid', '+2348000000000', '{"city":"Lagos"}', 5000, $3, 'test policy', now()) returning id`,
        [checkoutAttemptId, `INV-${randomUUID()}`, policyId],
      );
      const { rows: payments } = await pool.query<{ id: string }>(
        `insert into payment_attempts (order_id, idempotency_key, provider, status, amount_kobo, provider_amount, provider_currency,
          provider_amount_unit, initiated_at)
         values ($1, $2, 'bachs', 'pending', 5000, '50.00', 'NGN', 'major', now()) returning id`,
        [orders[0]!.id, `inv-payment-${randomUUID()}`],
      );
      await assertConflict(inventory.consume(payments[0]!.id), "order status paid without verified payment evidence cannot consume stock");
      await assert.rejects(pool.query("update payment_attempts set status='succeeded', confirmed_at=now() where id=$1", [payments[0]!.id]),
        (error: unknown) => typeof error === "object" && error !== null && "code" in error && (error as { code: string }).code === "23514",
        "the database rejects successful attempts without Bachs evidence");
      await pool.query("update payment_attempts set status='succeeded',confirmed_at=now(),provider_reference='ch_inventory_confirmed',provider_session_id='chk_inventory_confirmed',provider_amount_paid='50.00' where id=$1", [payments[0]!.id]);
      const consumed = await inventory.consume(payments[0]!.id);
      assert.equal(consumed[0]!.status, "consumed");
      assert.equal(consumed[0]!.orderId, orders[0]!.id);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 3, reserved: 0 });
      await inventory.consume(payments[0]!.id);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 3, reserved: 0 });
      await assertConflict(inventory.releaseAfterProviderExpiry(checkoutAttemptId, { confirmedAt: new Date(), paymentAttemptIds: [payments[0]!.id] }),
        "consumed stock cannot be released");
    });

    await t.test("consumption refuses to overwrite a reservation linked to another order", async () => {
      const fixture = await makeFixture("wrong-order-link", [2]);
      const checkoutAttemptId = await makeAttempt();
      await inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]);
      await pool.query("update checkout_attempts set status='ordered' where id=$1", [checkoutAttemptId]);
      const orderId = await makeOrder(checkoutAttemptId);
      const paymentAttemptId = await makePaymentAttempt(orderId, "succeeded");
      const otherCheckout = await makeAttempt();
      const otherOrderId = await makeOrder(otherCheckout);
      await pool.query("update stock_reservations set order_id=$2 where checkout_attempt_id=$1", [checkoutAttemptId, otherOrderId]);
      await assertConflict(inventory.consume(paymentAttemptId), "consumption cannot overwrite another order association");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 2, reserved: 1 });
      const row = (await pool.query("select order_id,status from stock_reservations where checkout_attempt_id=$1", [checkoutAttemptId])).rows[0]!;
      assert.equal(row.order_id, otherOrderId);
      assert.equal(row.status, "active");
    });

    await t.test("caller-owned payment reconciliation and consumption commit or roll back together", async () => {
      const fixture = await makeFixture("composed-payment-consume", [1]);
      const checkoutAttemptId = await makeAttempt();
      const reservation = (await inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]))[0]!;
      await pool.query("update checkout_attempts set status='ordered' where id=$1", [checkoutAttemptId]);
      const orderId = await makeOrder(checkoutAttemptId);
      const paymentAttemptId = await makePaymentAttempt(orderId, "pending");
      const composedDatabase = drizzle(pool, { schema: commerceSchema });
      const reconcileAndConsume = (abort: boolean) => composedDatabase.transaction(async (tx) => {
        await inventory.lockCheckoutAttemptForUpdate(tx, checkoutAttemptId);
        await tx.execute(sql`update payment_attempts set status='succeeded',confirmed_at=clock_timestamp(),provider_reference='ch_composed_confirmed',provider_session_id='chk_composed_confirmed',provider_amount_paid='25.00' where id=${paymentAttemptId}`);
        const consumed = await inventory.consumeInTransaction(tx, paymentAttemptId);
        if (abort) throw new Error("rollback composed payment transition");
        return consumed;
      });

      await assert.rejects(reconcileAndConsume(true), /rollback composed payment transition/);
      const afterRollback = (await pool.query("select status,confirmed_at from payment_attempts where id=$1", [paymentAttemptId])).rows[0]!;
      assert.equal(afterRollback.status, "pending");
      assert.equal(afterRollback.confirmed_at, null);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 1, reserved: 1 });
      assert.deepEqual((await pool.query("select status,order_id from stock_reservations where id=$1", [reservation.id])).rows[0],
        { status: "active", order_id: null });
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_id=$1 and action='inventory.reservations_consumed'", [checkoutAttemptId])).rows[0]!.count), 0);

      const consumed = await reconcileAndConsume(false);
      assert.equal(consumed[0]!.status, "consumed");
      assert.equal(consumed[0]!.orderId, orderId);
      assert.equal((await pool.query("select status from payment_attempts where id=$1", [paymentAttemptId])).rows[0]!.status, "succeeded");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 0, reserved: 0 });
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_id=$1 and action='inventory.reservations_consumed'", [checkoutAttemptId])).rows[0]!.count), 1);
    });

    await t.test("consume and expiry release serialize and a successful payment wins", async () => {
      const fixture = await makeFixture("consume-expiry-race", [1]);
      const checkoutAttemptId = await makeAttempt();
      await inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]);
      await pool.query("update checkout_attempts set status='ordered' where id=$1", [checkoutAttemptId]);
      const { rows: orders } = await pool.query<{ id: string }>(
        `insert into orders (checkout_attempt_id, order_reference, order_status, customer_name, customer_email, customer_phone,
          delivery_address, product_total_kobo, accepted_policy_version_id, accepted_policy_content, policy_accepted_at)
         values ($1, $2, 'pending_payment', 'Test Customer', 'race@example.invalid', '+2348000000000', '{"city":"Lagos"}', 2500, $3, 'test policy', now()) returning id`,
        [checkoutAttemptId, `INV-${randomUUID()}`, policyId],
      );
      const { rows: payments } = await pool.query<{ id: string }>(
        `insert into payment_attempts (order_id, idempotency_key, provider, status, amount_kobo, provider_amount, provider_currency,
          provider_amount_unit, initiated_at, confirmed_at,provider_reference,provider_session_id,provider_amount_paid)
         values ($1, $2, 'bachs', 'succeeded', 2500, '25.00', 'NGN', 'major', now(), now(),'ch_expiry_race_consume','chk_expiry_race_consume','25.00') returning id`,
        [orders[0]!.id, `inv-race-payment-${randomUUID()}`],
      );
      await pool.query("update checkout_attempts set status='expired',expires_at=clock_timestamp()-interval '1 second' where id=$1", [checkoutAttemptId]);
      const results = await Promise.allSettled([
        inventory.consume(payments[0]!.id),
        inventory.releaseAfterProviderExpiry(checkoutAttemptId, { confirmedAt: new Date(), paymentAttemptIds: [payments[0]!.id] }),
      ]);
      assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
      assert.equal(results.filter((result) => result.status === "rejected" && statusCode(result.reason) === 409).length, 1);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 0, reserved: 0 });
      assert.equal((await pool.query("select status from stock_reservations where checkout_attempt_id=$1", [checkoutAttemptId])).rows[0]!.status, "consumed");
    });

    await t.test("expiry release waits for payment reconciliation and rejects its newly confirmed success", async () => {
      const fixture = await makeFixture("expiry-payment-lock-race", [1]);
      const checkoutAttemptId = await makeAttempt();
      await inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]);
      await pool.query("update checkout_attempts set status='ordered' where id=$1", [checkoutAttemptId]);
      const orderId = await makeOrder(checkoutAttemptId);
      const paymentAttemptId = await makePaymentAttempt(orderId, "pending");
      await pool.query("update checkout_attempts set status='expired',expires_at=clock_timestamp()-interval '1 second' where id=$1", [checkoutAttemptId]);

      const reconciliation = await pool.connect();
      await reconciliation.query("begin");
      await reconciliation.query("select id from checkout_attempts where id=$1 for update", [checkoutAttemptId]);
      await reconciliation.query("update payment_attempts set status='succeeded',confirmed_at=clock_timestamp(),provider_reference='ch_expiry_lock_race',provider_session_id='chk_expiry_lock_race',provider_amount_paid='25.00' where id=$1", [paymentAttemptId]);
      const pendingRelease = inventory.releaseAfterProviderExpiry(checkoutAttemptId, {
        confirmedAt: new Date(), paymentAttemptIds: [paymentAttemptId],
      });
      try {
        await waitForLockWaiters(pool, 1, "from checkout_attempts where id");
      } finally {
        await reconciliation.query("commit");
        reconciliation.release();
      }
      await assertConflict(pendingRelease, "expiry release must recheck the payment state after acquiring the checkout mutex");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 1, reserved: 1 });
      assert.equal((await pool.query("select status from payment_attempts where id=$1", [paymentAttemptId])).rows[0]!.status, "succeeded");
      assert.equal((await pool.query("select status from stock_reservations where checkout_attempt_id=$1", [checkoutAttemptId])).rows[0]!.status, "active");
    });

    await t.test("policy acceptance snapshots are validated and immutable", async () => {
      const makePolicyCheckout = async () => {
        const { rows } = await pool.query<{ id: string }>(
          "insert into checkout_attempts(idempotency_key,status,policy_version_id,product_total_kobo) values($1,'priced',$2,2500) returning id",
          [`policy-${randomUUID()}`, policyId],
        );
        return rows[0]!.id;
      };
      const insertOrder = async (tx: PolicyTransaction, checkoutId: string, snapshot: {
        versionId: string; content: string; acceptedAt: Date;
      }) => {
        await tx.execute(sql`
          insert into orders(checkout_attempt_id,order_reference,customer_name,customer_email,customer_phone,delivery_address,
            product_total_kobo,accepted_policy_version_id,accepted_policy_content,policy_accepted_at)
          values(${checkoutId},${`POL-${randomUUID()}`},'Policy Test','policy@example.invalid','+2348000000000',
            '{"city":"Lagos"}'::jsonb,2500,${snapshot.versionId},${snapshot.content},${snapshot.acceptedAt})
        `);
      };

      await assert.rejects(
        db.transaction((tx) => policyService.validateCheckoutAcceptance(tx, { acceptedPolicyVersionId: policyId, policyAccepted: false })),
        (error: unknown) => statusCode(error) === 422,
        "unchecked acceptance must be rejected",
      );
      await assert.rejects(
        db.transaction((tx) => policyService.validateCheckoutAcceptance(tx, { acceptedPolicyVersionId: undefined, policyAccepted: true })),
        (error: unknown) => statusCode(error) === 422,
        "missing policy version must be rejected",
      );
      await assert.rejects(
        db.transaction((tx) => policyService.validateCheckoutAcceptance(tx, { acceptedPolicyVersionId: "not-a-uuid", policyAccepted: true })),
        (error: unknown) => statusCode(error) === 422,
        "invalid policy version identifier must be rejected",
      );

      const rollbackCheckout = await makePolicyCheckout();
      await assert.rejects(db.transaction(async (tx) => {
        const snapshot = await policyService.validateCheckoutAcceptance(tx, {
          acceptedPolicyVersionId: policyId,
          policyAccepted: true,
        });
        await insertOrder(tx, rollbackCheckout, snapshot);
        throw new Error("rollback accepted order");
      }), /rollback accepted order/);
      assert.equal(Number((await pool.query("select count(*)::int as count from orders where checkout_attempt_id=$1", [rollbackCheckout])).rows[0]!.count), 0,
        "policy acceptance and order creation roll back together");

      const checkoutId = await makePolicyCheckout();
      const snapshot = await db.transaction(async (tx) => {
        const accepted = await policyService.validateCheckoutAcceptance(tx, {
          acceptedPolicyVersionId: policyId,
          policyAccepted: true,
        });
        await insertOrder(tx, checkoutId, accepted);
        return accepted;
      });
      assert.equal(snapshot.versionId, policyId);
      assert.equal(snapshot.content, approvedPolicyContent.replace(/\r\n/g, "\n"));
      assert.ok(snapshot.acceptedAt instanceof Date);
      await assert.rejects(
        pool.query("update orders set accepted_policy_content = 'rewritten' where checkout_attempt_id = $1", [checkoutId]),
        { code: "55000" },
        "accepted policy text cannot be changed after order creation",
      );

      const secondPolicy = await db.transaction((tx) => policyService.publishVersionInTransaction(tx, "Revised policy version 2", adminId));
      assert.equal(secondPolicy.version, 2);
      const auditCountBeforeSeedReplay = Number((await pool.query("select count(*)::int as count from audit_events where action like 'policy.initial_%'")).rows[0]!.count);
      const seedReplay = await policyService.activateInitialPolicy(approvedPolicyContent);
      assert.equal(seedReplay.outcome, "already_published_superseded");
      assert.equal((await policyService.current()).versionId, secondPolicy.versionId,
        "repeating initial activation never re-points a later active policy to version 1");
      assert.equal(Number((await pool.query("select count(*)::int as count from policy_versions where version_number = 1")).rows[0]!.count), 1);
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where action like 'policy.initial_%'")).rows[0]!.count), auditCountBeforeSeedReplay,
        "an idempotent seed replay writes no duplicate audit events");
      const storedSnapshot = (await pool.query<{ accepted_policy_version_id: string; accepted_policy_content: string; policy_accepted_at: Date }>(
        "select accepted_policy_version_id,accepted_policy_content,policy_accepted_at from orders where checkout_attempt_id=$1",
        [checkoutId],
      )).rows[0]!;
      assert.equal(storedSnapshot.accepted_policy_version_id, policyId);
      assert.equal(storedSnapshot.accepted_policy_content, snapshot.content);
      assert.equal(storedSnapshot.policy_accepted_at.getTime(), snapshot.acceptedAt.getTime());
      await assert.rejects(
        db.transaction((tx) => policyService.validateCheckoutAcceptance(tx, { acceptedPolicyVersionId: policyId, policyAccepted: true })),
        (error: unknown) => statusCode(error) === 409 &&
          JSON.stringify((error as { getResponse(): unknown }).getResponse()).includes(secondPolicy.versionId),
        "stale acceptance is rejected with the current published version",
      );
      await pool.query("update orders set order_status = 'cancelled' where checkout_attempt_id = $1", [checkoutId]);
      await assert.rejects(
        pool.query("delete from orders where checkout_attempt_id = $1", [checkoutId]),
        { code: "55000" },
        "historical order policy snapshot cannot be deleted",
      );
      assert.equal(Number((await pool.query("select count(*)::int as count from active_policy")).rows[0]!.count), 1,
        "the active pointer remains a singleton");
    });

    await t.test("checkout and policy publication serialize across the order transaction", async () => {
      const makePolicyCheckout = async () => {
        const { rows } = await pool.query<{ id: string }>(
          "insert into checkout_attempts(idempotency_key,status,policy_version_id,product_total_kobo) values($1,'priced',$2,2500) returning id",
          [`policy-race-${randomUUID()}`, policyId],
        );
        return rows[0]!.id;
      };
      const insertPolicyOrder = async (tx: PolicyTransaction, checkoutId: string, snapshot: {
        versionId: string; content: string; acceptedAt: Date;
      }) => {
        await tx.execute(sql`
          insert into orders(checkout_attempt_id,order_reference,customer_name,customer_email,customer_phone,delivery_address,
            product_total_kobo,accepted_policy_version_id,accepted_policy_content,policy_accepted_at)
          values(${checkoutId},${`POL-${randomUUID()}`},'Policy Race','policy-race@example.invalid','+2348000000000',
            '{"city":"Lagos"}'::jsonb,2500,${snapshot.versionId},${snapshot.content},${snapshot.acceptedAt})
        `);
      };
      const current = await policyService.current();
      assert.equal(current.version, 2);

      const checkoutId = await makePolicyCheckout();
      let markCheckoutReady!: () => void;
      let allowCheckoutCommit!: () => void;
      const checkoutReady = new Promise<void>((resolveReady) => { markCheckoutReady = resolveReady; });
      const checkoutMayCommit = new Promise<void>((resolveCommit) => { allowCheckoutCommit = resolveCommit; });
      const checkoutFirst = db.transaction(async (tx) => {
        const accepted = await policyService.validateCheckoutAcceptance(tx, {
          acceptedPolicyVersionId: current.versionId,
          policyAccepted: true,
        });
        await insertPolicyOrder(tx, checkoutId, accepted);
        markCheckoutReady();
        await checkoutMayCommit;
        return accepted;
      });
      await checkoutReady;
      let markFirstPublicationReady!: () => void;
      let allowFirstPublicationCommit!: () => void;
      const publicationReady = new Promise<void>((resolveReady) => { markFirstPublicationReady = resolveReady; });
      const publicationMayCommit = new Promise<void>((resolveCommit) => { allowFirstPublicationCommit = resolveCommit; });
      const publisherWaiting = db.transaction(async (tx) => {
        const published = await policyService.publishVersionInTransaction(tx, "Revised policy version 3", adminId);
        markFirstPublicationReady();
        await publicationMayCommit;
        return published;
      });
      try {
        await waitForLockWaiters(pool, 1, "from active_policy where id = 1 for update");
        assert.equal((await policyService.current()).versionId, current.versionId,
          "the publisher cannot change the pointer while an accepting checkout holds FOR SHARE");
      } finally {
        allowCheckoutCommit();
      }
      const checkoutSnapshot = await checkoutFirst;
      await publicationReady;
      allowFirstPublicationCommit();
      const checkoutFirstPublication = await publisherWaiting;
      assert.equal(checkoutSnapshot.versionId, current.versionId);
      assert.equal(checkoutFirstPublication.version, 3);
      assert.equal((await pool.query("select accepted_policy_version_id from orders where checkout_attempt_id=$1", [checkoutId])).rows[0]!.accepted_policy_version_id,
        current.versionId, "checkout that locked first commits its accepted version before publication");

      const beforePublishFirst = await policyService.current();
      const publisherReady = new Promise<void>((resolveReady) => { markFirstPublicationReady = resolveReady; });
      const publisherCanCommit = new Promise<void>((resolveCommit) => { allowFirstPublicationCommit = resolveCommit; });
      const publisherFirst = db.transaction(async (tx) => {
        const published = await policyService.publishVersionInTransaction(tx, "Revised policy version 4", adminId);
        markFirstPublicationReady();
        await publisherCanCommit;
        return published;
      });
      await publisherReady;
      const staleCheckoutId = await makePolicyCheckout();
      const staleCheckout = db.transaction(async (tx) => {
        const accepted = await policyService.validateCheckoutAcceptance(tx, {
          acceptedPolicyVersionId: beforePublishFirst.versionId,
          policyAccepted: true,
        });
        await insertPolicyOrder(tx, staleCheckoutId, accepted);
      });
      try {
        await waitForLockWaiters(pool, 1, "from active_policy where id = 1 for share");
      } finally {
        allowFirstPublicationCommit();
      }
      const fourthPolicy = await publisherFirst;
      await assert.rejects(staleCheckout, (error: unknown) => statusCode(error) === 409 &&
        JSON.stringify((error as { getResponse(): unknown }).getResponse()).includes(fourthPolicy.versionId),
      "checkout waiting behind publication must reject its stale version");
      assert.equal(Number((await pool.query("select count(*)::int as count from orders where checkout_attempt_id=$1", [staleCheckoutId])).rows[0]!.count), 0,
        "stale checkout cannot persist an order");

      await assert.rejects(db.transaction(async (tx) => {
        await policyService.publishVersionInTransaction(tx, "Rolled back policy version", adminId);
        throw new Error("rollback policy publication");
      }), /rollback policy publication/);
      assert.equal((await policyService.current()).versionId, fourthPolicy.versionId,
        "failed publication rolls back the active pointer");
      assert.equal(Number((await pool.query("select count(*)::int as count from policy_versions")).rows[0]!.count), 4,
        "failed publication leaves no phantom history row");
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where action like 'policy.%'")).rows[0]!.count), 8,
        "publication and activation audit history is append-only and complete");
    });

    await t.test("guest checkout snapshots, tokens, idempotency, and recovery remain transactional", async (t) => {
      const database = drizzle(pool, { schema: commerceSchema });
      const currentPolicy = await policyService.current();
      const fixtureSlug = `guest-${randomUUID().slice(0, 8)}`;
      const fixture = await makeFixture(fixtureSlug, [5, 2]);
      const auth = {
        authorize: async () => ({ actorAdminId: adminId, verificationId: randomUUID() }),
      };
      const commerce = new CommerceService(database, inventory, policyService, auth);
      await t.test("checkout rate limits share hashed client counters in PostgreSQL", async () => {
        const address = "203.0.113.195";
        for (let count = 1; count <= 10; count += 1) {
          const result = await commerce.consumeCheckoutRateLimit(address);
          assert.equal(result.allowed, true);
        }
        const limited = await commerce.consumeCheckoutRateLimit(address);
        assert.equal(limited.allowed, false);
        assert.ok(limited.retryAfterSeconds >= 1 && limited.retryAfterSeconds <= 60);
        const stored = (await pool.query<{ clientKeyHash: string; requestCount: number }>(
          "select client_key_hash as \"clientKeyHash\",request_count as \"requestCount\" from checkout_rate_limits where client_key_hash=$1",
          [createHash("sha256").update(address).digest("hex")])).rows[0]!;
        assert.equal(stored.requestCount, 11);
        assert.notEqual(stored.clientKeyHash, address, "rate-limit storage must not persist the raw client IP");
      });
      const customer = {
        name: "Guest Checkout Test",
        email: `guest-${randomUUID()}@example.invalid`,
        phone: "+2348000000000",
        deliveryAddress: { line1: "10 Sample Road", city: "Lagos", state: "Lagos", country: "NG" },
      };
      const items = [
        { variantId: fixture.variantIds[0]!, quantity: 1 },
        { variantId: fixture.variantIds[1]!, quantity: 2 },
      ];
      const payload = { items, customer, acceptedPolicyVersionId: currentPolicy.versionId, policyAccepted: true };

      const preview = await commerce.preview(items);
      assert.deepEqual((preview as { productTotal: unknown }).productTotal, { amountKobo: 7500, currency: "NGN" });
      assert.equal((preview as { deliveryChargeExcluded: boolean }).deliveryChargeExcluded, true);
      await assert.rejects(commerce.preview([{ variantId: fixture.variantIds[1]!, quantity: 3 }]), (error: unknown) => statusCode(error) === 409,
        "preview rejects an unavailable requested quantity without reserving stock");
      assert.equal(Number((await pool.query("select reserved from variant_stock where variant_id=$1", [fixture.variantIds[1]])).rows[0]!.reserved), 0);

      const invalidKeys = ["invalid-guest", "missing-acceptance", "false-acceptance", "invalid-policy", "stale-policy"]
        .map((prefix) => `${prefix}-${randomUUID()}`);
      await assert.rejects(commerce.checkout(invalidKeys[0]!, { ...payload, customer: { ...customer, email: "not-an-email" } }),
        (error: unknown) => statusCode(error) === 400, "invalid guest contact data is rejected");
      await assert.rejects(commerce.checkout(invalidKeys[1]!, { ...payload, policyAccepted: undefined }),
        (error: unknown) => statusCode(error) === 422, "missing affirmative policy acceptance is rejected");
      await assert.rejects(commerce.checkout(invalidKeys[2]!, { ...payload, policyAccepted: false }),
        (error: unknown) => statusCode(error) === 422, "false policy acceptance is rejected");
      await assert.rejects(commerce.checkout(invalidKeys[3]!, { ...payload, acceptedPolicyVersionId: "not-a-uuid" }),
        (error: unknown) => statusCode(error) === 422, "malformed policy version IDs are rejected");
      await assert.rejects(commerce.checkout(invalidKeys[4]!, { ...payload, acceptedPolicyVersionId: randomUUID() }),
        (error: unknown) => statusCode(error) === 409, "stale policy versions are rejected");
      assert.equal(Number((await pool.query("select count(*)::int as count from checkout_attempts where idempotency_key=any($1::varchar[])", [invalidKeys])).rows[0]!.count), 0,
        "invalid guest or policy inputs leave no durable idempotency claim");

      const missingVariantKey = `missing-variant-${randomUUID()}`;
      await assert.rejects(commerce.checkout(missingVariantKey, { ...payload, items: [{ variantId: randomUUID(), quantity: 1 }] }),
        (error: unknown) => statusCode(error) === 409, "missing variants fail closed as availability changes");
      const unpublishedFixture = await makeFixture(`guest-unpublished-${randomUUID().slice(0, 8)}`, [2]);
      await pool.query("update products set status='draft' where id=$1", [unpublishedFixture.productId]);
      const unpublishedKey = `unpublished-product-${randomUUID()}`;
      await assert.rejects(commerce.checkout(unpublishedKey, { ...payload, items: [{ variantId: unpublishedFixture.variantIds[0]!, quantity: 1 }] }),
        (error: unknown) => statusCode(error) === 409, "unpublished products cannot be ordered");
      const unavailableCheckoutKey = `out-of-stock-${randomUUID()}`;
      await assert.rejects(commerce.checkout(unavailableCheckoutKey, { ...payload, items: [{ variantId: fixture.variantIds[1]!, quantity: 3 }] }),
        (error: unknown) => statusCode(error) === 409, "order creation rechecks stock after a preview");
      assert.equal(Number((await pool.query("select count(*)::int as count from checkout_attempts where idempotency_key=any($1::varchar[])", [[missingVariantKey, unpublishedKey, unavailableCheckoutKey]])).rows[0]!.count), 0,
        "unavailable variants and products roll back their idempotency claims");

      const idempotencyKey = `guest-success-${randomUUID()}`;
      const created = await commerce.checkout(idempotencyKey, payload);
      assert.equal(created.replay, false);
      if (created.replay) assert.fail("first successful checkout must return its token once");
      const orderReference = String(created.data.orderReference);
      const rawToken = String(created.data.guestAccessToken);
      const rawPaymentToken = String(created.data.paymentInitiationToken);
      assert.equal(created.data.orderStatus, "pending_payment");
      assert.deepEqual(created.data.productPayment, { status: "created" });
      assert.equal(Object.hasOwn(created.data, "checkoutUrl"), false, "COD-395 does not start provider checkout");
      assert.match(rawToken, /^[A-Za-z0-9_-]{43}$/);
      assert.match(rawPaymentToken, /^[A-Za-z0-9_-]{43}$/);

      const persisted = (await pool.query<{
        id: string; checkoutAttemptId: string; total: string; acceptedPolicyContent: string; acceptedPolicyAt: Date;
      }>(`select o.id,o.checkout_attempt_id as "checkoutAttemptId",o.product_total_kobo::text as total,
                 o.accepted_policy_content as "acceptedPolicyContent",o.policy_accepted_at as "acceptedPolicyAt"
          from orders o where o.order_reference=$1`, [orderReference])).rows[0]!;
      assert.equal(persisted.total, "7500");
      assert.equal(persisted.acceptedPolicyContent, currentPolicy.content);
      assert.ok(persisted.acceptedPolicyAt instanceof Date);
      const storedToken = (await pool.query<{ tokenHash: string; lifetime: string }>(
        `select token_hash as "tokenHash",extract(epoch from expires_at-issued_at)::text as lifetime
         from guest_order_tokens where order_id=$1`, [persisted.id])).rows[0]!;
      assert.equal(storedToken.tokenHash, createHash("sha256").update(rawToken).digest("hex"));
      assert.notEqual(storedToken.tokenHash, rawToken);
      assert.equal(storedToken.lifetime, "7776000.000000");
      const storedPaymentToken = (await pool.query<{ tokenHash: string; lifetime: string; attemptMatches: boolean }>(
        `select pit.token_hash as "tokenHash",extract(epoch from pit.expires_at-pit.issued_at)::text as lifetime,
                pit.payment_attempt_id=(select id from payment_attempts where order_id=$1) as "attemptMatches"
         from payment_initiation_tokens pit join payment_attempts pa on pa.id=pit.payment_attempt_id
         where pa.order_id=$1`, [persisted.id])).rows[0]!;
      assert.equal(storedPaymentToken.tokenHash, createHash("sha256").update(rawPaymentToken).digest("hex"));
      assert.notEqual(storedPaymentToken.tokenHash, rawPaymentToken);
      assert.equal(storedPaymentToken.lifetime, "86400.000000");
      assert.equal(storedPaymentToken.attemptMatches, true);
      assert.equal(Number((await pool.query("select reserved from variant_stock where variant_id=$1", [fixture.variantIds[1]])).rows[0]!.reserved), 0);
      assert.deepEqual((await pool.query("select status from payment_attempts where order_id=$1", [persisted.id])).rows[0], { status: "created" });
      assert.equal(Number((await pool.query("select count(*)::int as count from payment_events where payment_attempt_id in (select id from payment_attempts where order_id=$1)", [persisted.id])).rows[0]!.count), 1);
      const orderNotification = (await pool.query<{ idempotencyKey: string; eventType: string; recipient: string; payload: { orderId?: string; orderReference?: string; productTotalKobo?: string } }>(
        `select idempotency_key as "idempotencyKey",event_type as "eventType",recipient,payload
         from email_outbox where idempotency_key=$1`, [`cod395:order-created:${persisted.id}`])).rows[0]!;
      assert.equal(orderNotification.eventType, "guest_order.created");
      assert.equal(orderNotification.recipient, customer.email);
      assert.deepEqual(orderNotification.payload, { orderId: persisted.id, orderReference, productTotalKobo: "7500" });
      assert.equal(JSON.stringify(orderNotification.payload).includes(rawToken), false,
        "transactional notification does not persist the guest bearer token");

      const receipt = await commerce.guestOrder(orderReference, rawToken);
      assert.equal((receipt as { orderStatus: string }).orderStatus, "pending_payment");
      assert.equal(Object.hasOwn(receipt, "customerEmail"), false);
      assert.equal(Object.hasOwn(receipt, "deliveryAddress"), false);
      assert.equal(((receipt as { items: Array<{ productName: string }> }).items)[0]!.productName.startsWith("Inventory guest-"), true);
      await assert.rejects(commerce.guestOrder(orderReference, "A".repeat(43)), (error: unknown) => statusCode(error) === 404);
      await assert.rejects(commerce.guestOrder(`${orderReference}-wrong`, rawToken), (error: unknown) => statusCode(error) === 404);

      const replay = await commerce.checkout(idempotencyKey, { ...payload, customer: { ...customer, name: "Changed valid body" } });
      assert.deepEqual(replay, { replay: true, orderReference });
      assert.equal(Number((await pool.query("select count(*)::int as count from orders where checkout_attempt_id=$1", [persisted.checkoutAttemptId])).rows[0]!.count), 1);
      assert.equal(Number((await pool.query("select count(*)::int as count from stock_reservations where checkout_attempt_id=$1", [persisted.checkoutAttemptId])).rows[0]!.count), 0);

      await t.test("payment initiation reserves once and inquiry consumes only the exactly verified charge", async (t) => {
        const priorApiKey = process.env.BACHS_API_KEY;
        const priorOrigin = process.env.AURAY_STOREFRONT_ORIGIN;
        process.env.BACHS_API_KEY = "sandbox-integration-test-key";
        process.env.AURAY_STOREFRONT_ORIGIN = "https://storefront.example.invalid";
        t.after(() => {
          if (priorApiKey === undefined) delete process.env.BACHS_API_KEY; else process.env.BACHS_API_KEY = priorApiKey;
          if (priorOrigin === undefined) delete process.env.AURAY_STOREFRONT_ORIGIN; else process.env.AURAY_STOREFRONT_ORIGIN = priorOrigin;
        });
        const payableFixture = await makeFixture(`payment-${randomUUID().slice(0, 8)}`, [5]);
        const payableKey = `payment-init-${randomUUID()}`;
        const payableOrder = await commerce.checkout(payableKey, { ...payload, items: [{ variantId: payableFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(payableOrder.replay, false);
        if (payableOrder.replay) assert.fail("new payment test order must return its token");
        const payableReference = String(payableOrder.data.orderReference);
        const paymentToken = String(payableOrder.data.paymentInitiationToken);
        const originalInitiate = async () => ({ providerSessionId: "chk_payment_integration", checkoutUrl: "https://sandbox-checkout.bachs.io/session/payment-integration", expiresAt: new Date(Date.now() + 60_000), status: "open" });
        let providerInitiations = 0;
        let webhookVerifications = 0;
        const gateway = {
          initiateCheckout: async () => { providerInitiations += 1; return originalInitiate(); },
          getPaymentStatus: async () => ({ eventId: "", type: "inquiry", status: "pending" as const }),
          getCheckoutSession: async (checkoutId: string) => ({
            checkoutId, status: "completed", paymentStatus: "succeeded", amount: "100.00", currency: "NGN",
            reference: payableReference, chargeId: "ch_payment_integration", chargeStatus: "succeeded", chargeAmount: "102.00", chargeCurrency: "NGN",
          }),
          getPayment: async () => ({ paymentId: "ch_payment_integration", checkoutId: "chk_payment_integration", status: "succeeded", refundable: true,
            amount: "102.00", amountPaid: "102.00", currency: "NGN", paymentMethod: "NGN_CARD", feeAmount: "2.00", feeCurrency: "NGN",
            merchantBearsCost: false, feePaidBy: "customer" }),
          normalizePaymentEvent: () => ({ eventId: "evt_payment_integration", type: "collection.succeeded", status: "succeeded" as const,
            providerSessionId: "chk_payment_integration", chargeId: "ch_payment_integration", orderReference: payableReference,
            amount: "100.00", currency: "NGN" }),
          verifyWebhook: () => { webhookVerifications += 1; return true; },
          initiateRefund: async () => ({ providerRefundId: "", status: "unknown" as const, amount: null, currency: "NGN" }),
          getRefundStatus: async () => ({ providerRefundId: "", status: "unknown" as const, amount: null, currency: "NGN" }),
        };
        const payments = new PaymentService(database, inventory, gateway as never);
        const [firstInitiation, duplicateInitiation] = await Promise.all([
          payments.initiate(payableReference, paymentToken),
          payments.initiate(payableReference, paymentToken),
        ]);
        assert.equal(providerInitiations, 1, "concurrent calls dispatch only one provider checkout");
        assert.equal(Number((await pool.query("select reserved from variant_stock where variant_id=$1", [payableFixture.variantIds[0]])).rows[0]!.reserved), 4,
          "provider dispatch begins only after stock is reserved exactly once");
        assert.ok([firstInitiation, duplicateInitiation].some((result) => result.checkoutUrl === "https://sandbox-checkout.bachs.io/session/payment-integration"));
        assert.ok([firstInitiation, duplicateInitiation].some((result) => result.recovery === "payment_status_inquiry"));
        await assert.rejects(payments.initiate(payableReference, String(payableOrder.data.guestAccessToken)), (error: unknown) => statusCode(error) === 404,
          "the read-only guest token cannot initiate payment");

        const rawEvent = Buffer.from(JSON.stringify({ id: "evt_payment_integration", type: "collection.succeeded", data: {
          checkout_id: "chk_payment_integration", payment_id: "ch_payment_integration", reference: payableReference,
          amount: "100.00", currency: "NGN",
        } }));
        assert.deepEqual(await payments.receiveWebhook(rawEvent, "signed-test-value", undefined), { accepted: true, duplicate: false });
        assert.deepEqual(await payments.receiveWebhook(rawEvent, "signed-test-value", undefined), { accepted: true, duplicate: true });
        assert.equal(webhookVerifications, 2, "even duplicate deliveries must pass signature verification");

        const concurrentReconcile = await Promise.all([payments.reconcilePending(), payments.reconcilePending()]);
        assert.equal(concurrentReconcile.reduce((sum, result) => sum + result.succeeded, 0), 1,
          "a concurrent reconciliation lease consumes the successful payment once");
        const settled = (await pool.query<{ orderStatus: string; paymentStatus: string; reservationStatus: string; onHand: number; reserved: number; providerAmount: string; paidAmount: string; feeAmount: string; feePaidBy: string }>(
          `select o.order_status as "orderStatus",pa.status as "paymentStatus",sr.status as "reservationStatus",
                  pa.provider_amount as "providerAmount",pa.provider_amount_paid as "paidAmount",
                  pa.provider_fee_amount as "feeAmount",pa.provider_fee_paid_by as "feePaidBy",
                  vs.on_hand as "onHand",vs.reserved
           from orders o join payment_attempts pa on pa.order_id=o.id
           join stock_reservations sr on sr.order_id=o.id
           join variant_stock vs on vs.variant_id=sr.variant_id where o.order_reference=$1`, [payableReference])).rows[0]!;
        assert.equal(settled.orderStatus, "paid");
        assert.equal(settled.paymentStatus, "succeeded");
        assert.equal(settled.reservationStatus, "consumed");
        assert.equal(settled.providerAmount, "100.00", "provider base amount remains distinct from the customer's fee-inclusive payment");
        assert.equal(settled.paidAmount, "102.00");
        assert.equal(settled.feeAmount, "2.00");
        assert.equal(settled.feePaidBy, "customer");
        assert.equal(settled.onHand, 1);
        assert.equal(settled.reserved, 0);
        assert.equal(Number((await pool.query("select count(*)::int as count from provider_webhook_events where provider_event_id='evt_payment_integration' and processing_status='processed'")).rows[0]!.count), 1);

        const expiryRaceFixture = await makeFixture(`expiry-race-${randomUUID().slice(0, 8)}`, [5]);
        const expiryRaceOrder = await commerce.checkout(`payment-expiry-race-${randomUUID()}`, { ...payload, items: [{ variantId: expiryRaceFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(expiryRaceOrder.replay, false);
        if (expiryRaceOrder.replay) assert.fail("expiry race fixture must create a new order");
        const expiryRaceReference = String(expiryRaceOrder.data.orderReference);
        const expiryRaceSessionId = "chk_expiry_race";
        let snapshotRequested!: () => void;
        let returnStaleSnapshot!: () => void;
        const staleSnapshotRequested = new Promise<void>((resolve) => { snapshotRequested = resolve; });
        const staleSnapshotGate = new Promise<void>((resolve) => { returnStaleSnapshot = resolve; });
        let useStaleSnapshot = true;
        const expiryRaceGateway = {
          ...gateway,
          initiateCheckout: async () => ({ providerSessionId: expiryRaceSessionId, checkoutUrl: "https://sandbox-checkout.bachs.io/expiry-race",
            expiresAt: new Date(Date.now() + 60_000), status: "open" }),
          getCheckoutSession: async () => {
            if (useStaleSnapshot) {
              snapshotRequested();
              await staleSnapshotGate;
              return { checkoutId: expiryRaceSessionId, status: "expired", paymentStatus: "expired",
                amount: "100.00", currency: "NGN", reference: expiryRaceReference };
            }
            return { checkoutId: expiryRaceSessionId, status: "completed", paymentStatus: "succeeded",
              amount: "100.00", currency: "NGN", reference: expiryRaceReference, chargeId: "ch_expiry_race",
              chargeStatus: "succeeded", chargeAmount: "102.00", chargeCurrency: "NGN" };
          },
          getPayment: async () => ({ paymentId: "ch_expiry_race", checkoutId: expiryRaceSessionId, status: "succeeded", refundable: true,
            amount: "102.00", amountPaid: "102.00", currency: "NGN", paymentMethod: "NGN_CARD", feeAmount: "2.00", feeCurrency: "NGN",
            merchantBearsCost: false, feePaidBy: null }),
          normalizePaymentEvent: () => ({ eventId: "evt_expiry_race", type: "collection.succeeded", status: "succeeded" as const,
            providerSessionId: expiryRaceSessionId, chargeId: "ch_expiry_race", orderReference: expiryRaceReference,
            amount: "100.00", currency: "NGN" }),
        };
        const expiryRacePayments = new PaymentService(database, inventory, expiryRaceGateway as never);
        await expiryRacePayments.initiate(expiryRaceReference, String(expiryRaceOrder.data.paymentInitiationToken));
        const staleExpiryScan = expiryRacePayments.reconcilePending(1);
        await staleSnapshotRequested;
        const expiryRaceEvent = Buffer.from(JSON.stringify({ id: "evt_expiry_race", type: "collection.succeeded", data: {
          checkout_id: expiryRaceSessionId, payment_id: "ch_expiry_race", reference: expiryRaceReference, amount: "100.00", currency: "NGN",
        } }));
        await expiryRacePayments.receiveWebhook(expiryRaceEvent, "signed-test-value", undefined);
        returnStaleSnapshot();
        const staleExpiryResult = await staleExpiryScan;
        assert.equal(staleExpiryResult.closed, 0, "a success event received during stale expiry inquiry prevents stock release");
        assert.equal(Number((await pool.query("select reserved from variant_stock where variant_id=$1", [expiryRaceFixture.variantIds[0]])).rows[0]!.reserved), 4,
          "the late success hint retains the active reservation until authoritative payment inquiry");
        assert.notEqual((await pool.query("select processing_status from provider_webhook_events where provider_event_id='evt_expiry_race'")).rows[0]!.processing_status,
          "processed", "the stale expiry response must not acknowledge a newer success event");
        useStaleSnapshot = false;
        const expiryRaceSettlement = await expiryRacePayments.reconcilePending(1);
        assert.equal(expiryRaceSettlement.succeeded, 1);
        assert.equal((await pool.query("select order_status from orders where order_reference=$1", [expiryRaceReference])).rows[0]!.order_status, "paid");

        const chargeExpiryFixture = await makeFixture(`charge-expiry-${randomUUID().slice(0, 8)}`, [5]);
        const chargeExpiryOrder = await commerce.checkout(`payment-charge-expiry-${randomUUID()}`, { ...payload, items: [{ variantId: chargeExpiryFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(chargeExpiryOrder.replay, false);
        if (chargeExpiryOrder.replay) assert.fail("charge expiry fixture must create a new order");
        const chargeExpiryReference = String(chargeExpiryOrder.data.orderReference);
        const chargeExpirySession = "chk_charge_expiry";
        let chargeExpiryState: "open" | "expired" = "open";
        const chargeExpiryGateway = {
          ...gateway,
          initiateCheckout: async () => ({ providerSessionId: chargeExpirySession, checkoutUrl: "https://sandbox-checkout.bachs.io/charge-expiry",
            expiresAt: new Date(Date.now() + 60_000), status: "open" }),
          getCheckoutSession: async () => ({ checkoutId: chargeExpirySession, status: chargeExpiryState, paymentStatus: "failed",
            amount: "100.00", currency: "NGN", reference: chargeExpiryReference, chargeId: "ch_zero_collected",
            chargeStatus: "failed", chargeAmount: "0.00", chargeCurrency: "NGN" }),
          getPayment: async () => ({ paymentId: "ch_zero_collected", checkoutId: chargeExpirySession, status: "failed", refundable: false,
            amount: "100.00", amountPaid: "0.00", currency: "NGN", paymentMethod: "NGN_CARD", feeAmount: "0.00", feeCurrency: "NGN",
            merchantBearsCost: false, feePaidBy: "customer" }),
        };
        const chargeExpiryPayments = new PaymentService(database, inventory, chargeExpiryGateway as never);
        await chargeExpiryPayments.initiate(chargeExpiryReference, String(chargeExpiryOrder.data.paymentInitiationToken));
        const failedCollectionOpen = await chargeExpiryPayments.reconcilePending(1);
        assert.equal(failedCollectionOpen.closed, 0, "an individual failed collection cannot release stock while checkout remains open");
        assert.equal(Number((await pool.query("select reserved from variant_stock where variant_id=$1", [chargeExpiryFixture.variantIds[0]])).rows[0]!.reserved), 4);
        chargeExpiryState = "expired";
        const failedCollectionExpired = await chargeExpiryPayments.reconcilePending(1);
        assert.equal(failedCollectionExpired.closed, 1, "a terminal checkout plus a verified zero-paid charge releases stock");
        assert.equal(Number((await pool.query("select reserved from variant_stock where variant_id=$1", [chargeExpiryFixture.variantIds[0]])).rows[0]!.reserved), 0);
        assert.equal((await pool.query("select order_status from orders where order_reference=$1", [chargeExpiryReference])).rows[0]!.order_status, "cancelled");

        const contradictoryExpiryFixture = await makeFixture(`contradictory-expiry-${randomUUID().slice(0, 8)}`, [5]);
        const contradictoryExpiryOrder = await commerce.checkout(`payment-contradictory-expiry-${randomUUID()}`, { ...payload, items: [{ variantId: contradictoryExpiryFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(contradictoryExpiryOrder.replay, false);
        if (contradictoryExpiryOrder.replay) assert.fail("contradictory expiry fixture must create a new order");
        const contradictoryExpiryReference = String(contradictoryExpiryOrder.data.orderReference);
        const contradictoryExpirySession = "chk_contradictory_expiry";
        const contradictoryExpiryPayments = new PaymentService(database, inventory, {
          ...gateway,
          initiateCheckout: async () => ({ providerSessionId: contradictoryExpirySession, checkoutUrl: "https://sandbox-checkout.bachs.io/contradictory-expiry",
            expiresAt: new Date(Date.now() + 60_000), status: "open" }),
          getCheckoutSession: async () => ({ checkoutId: contradictoryExpirySession, status: "expired", paymentStatus: "succeeded",
            amount: "100.00", currency: "NGN", reference: contradictoryExpiryReference, chargeId: "ch_contradictory_expiry",
            chargeStatus: "failed", chargeAmount: "0.00", chargeCurrency: "NGN" }),
          getPayment: async () => ({ paymentId: "ch_contradictory_expiry", checkoutId: contradictoryExpirySession, status: "failed", refundable: false,
            amount: "100.00", amountPaid: "0.00", currency: "NGN", paymentMethod: "NGN_CARD", feeAmount: "0.00", feeCurrency: "NGN",
            merchantBearsCost: false, feePaidBy: "customer" }),
        } as never);
        await contradictoryExpiryPayments.initiate(contradictoryExpiryReference, String(contradictoryExpiryOrder.data.paymentInitiationToken));
        const contradictoryExpiryResult = await contradictoryExpiryPayments.reconcilePending(1);
        assert.equal(contradictoryExpiryResult.closed, 0, "a successful checkout snapshot contradicts a zero-paid failed charge and cannot release stock");
        assert.ok(contradictoryExpiryResult.held >= 1);
        const contradictoryExpiryState = (await pool.query(`select o.order_status,pa.status,vs.reserved from orders o
          join payment_attempts pa on pa.order_id=o.id join stock_reservations sr on sr.order_id=o.id
          join variant_stock vs on vs.variant_id=sr.variant_id where o.order_reference=$1`, [contradictoryExpiryReference])).rows[0]!;
        assert.deepEqual(contradictoryExpiryState, { order_status: "on_hold", status: "on_hold", reserved: 4 });

        const mismatchFixture = await makeFixture(`payment-mismatch-${randomUUID().slice(0, 8)}`, [5]);
        const mismatchOrder = await commerce.checkout(`payment-mismatch-${randomUUID()}`, { ...payload, items: [{ variantId: mismatchFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(mismatchOrder.replay, false);
        if (mismatchOrder.replay) assert.fail("mismatched payment fixture must create a new order");
        const mismatchReference = String(mismatchOrder.data.orderReference);
        const mismatchSession = "chk_payment_mismatch";
        const mismatchGateway = {
          ...gateway,
          initiateCheckout: async () => ({ providerSessionId: mismatchSession, checkoutUrl: "https://sandbox-checkout.bachs.io/payment-mismatch",
            expiresAt: new Date(Date.now() + 60_000), status: "open" }),
          getCheckoutSession: async () => ({ checkoutId: mismatchSession, status: "completed", paymentStatus: "succeeded",
            amount: "100.00", currency: "NGN", reference: mismatchReference, chargeId: "ch_amount_mismatch",
            chargeStatus: "succeeded", chargeAmount: "103.00", chargeCurrency: "NGN" }),
          getPayment: async () => ({ paymentId: "ch_amount_mismatch", checkoutId: mismatchSession, status: "succeeded", refundable: false,
            amount: "102.00", amountPaid: "103.00", currency: "NGN", paymentMethod: "NGN_CARD", feeAmount: "3.00", feeCurrency: "NGN",
            merchantBearsCost: false, feePaidBy: "customer" }),
        };
        const mismatchPayments = new PaymentService(database, inventory, mismatchGateway as never);
        await mismatchPayments.initiate(mismatchReference, String(mismatchOrder.data.paymentInitiationToken));
        const mismatchResult = await mismatchPayments.reconcilePending(1);
        assert.equal(mismatchResult.held, 1);
        assert.equal(mismatchResult.succeeded, 0);
        const mismatchEvidence = (await pool.query("select o.order_status,pa.status,pa.provider_reference,pa.provider_amount,pa.provider_amount_paid,pa.provider_currency,pa.provider_fee_amount,pa.provider_fee_paid_by,pa.provider_payment_method,pa.provider_is_refundable,vs.reserved from orders o join payment_attempts pa on pa.order_id=o.id join stock_reservations sr on sr.order_id=o.id join variant_stock vs on vs.variant_id=sr.variant_id where o.order_reference=$1", [mismatchReference])).rows[0]!;
        assert.deepEqual(mismatchEvidence, { order_status: "on_hold", status: "on_hold", provider_reference: "ch_amount_mismatch",
          provider_amount: "100.00", provider_amount_paid: "103.00", provider_currency: "NGN", provider_fee_amount: "3.00",
          provider_fee_paid_by: "customer", provider_payment_method: "NGN_CARD", provider_is_refundable: false, reserved: 4 });

        const wrongCurrencyFixture = await makeFixture(`payment-currency-${randomUUID().slice(0, 8)}`, [5]);
        const wrongCurrencyOrder = await commerce.checkout(`payment-currency-${randomUUID()}`, { ...payload, items: [{ variantId: wrongCurrencyFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(wrongCurrencyOrder.replay, false);
        if (wrongCurrencyOrder.replay) assert.fail("wrong-currency payment fixture must create a new order");
        const wrongCurrencyReference = String(wrongCurrencyOrder.data.orderReference);
        const wrongCurrencySession = "chk_payment_wrong_currency";
        const wrongCurrencyPayments = new PaymentService(database, inventory, {
          ...gateway,
          initiateCheckout: async () => ({ providerSessionId: wrongCurrencySession, checkoutUrl: "https://sandbox-checkout.bachs.io/wrong-currency",
            expiresAt: new Date(Date.now() + 60_000), status: "open" }),
          getCheckoutSession: async () => ({ checkoutId: wrongCurrencySession, status: "completed", paymentStatus: "succeeded",
            amount: "100.00", currency: "NGN", reference: wrongCurrencyReference, chargeId: "ch_wrong_currency",
            chargeStatus: "succeeded", chargeAmount: "103.00", chargeCurrency: "NGN" }),
          getPayment: async () => ({ paymentId: "ch_wrong_currency", checkoutId: wrongCurrencySession, status: "succeeded", refundable: true,
            amount: "100.00", amountPaid: "103.00", currency: "USD", paymentMethod: "NGN_CARD", feeAmount: "3.00", feeCurrency: "USD",
            merchantBearsCost: false, feePaidBy: "customer" }),
        } as never);
        await wrongCurrencyPayments.initiate(wrongCurrencyReference, String(wrongCurrencyOrder.data.paymentInitiationToken));
        assert.equal((await wrongCurrencyPayments.reconcilePending(1)).held, 1);
        const wrongCurrencyEvidence = (await pool.query(`select o.order_status,pa.status,pa.provider_reference,pa.provider_currency,
            pa.provider_amount_paid,pa.confirmed_at is not null as captured,vs.reserved
          from orders o join payment_attempts pa on pa.order_id=o.id join stock_reservations sr on sr.order_id=o.id
          join variant_stock vs on vs.variant_id=sr.variant_id where o.order_reference=$1`, [wrongCurrencyReference])).rows[0]!;
        assert.deepEqual(wrongCurrencyEvidence, { order_status: "on_hold", status: "on_hold", provider_reference: "ch_wrong_currency",
          provider_currency: "NGN", provider_amount_paid: null, captured: true, reserved: 4 });
        const wrongCurrencyEvent = (await pool.query<{ details: Record<string, unknown> }>(
          "select details from payment_events where payment_attempt_id=(select pa.id from payment_attempts pa join orders o on o.id=pa.order_id where o.order_reference=$1) and event_type='provider_payment_mismatch'",
          [wrongCurrencyReference])).rows[0]!.details;
        assert.equal(wrongCurrencyEvent.currency, "USD", "unexpected currency remains available in audit evidence without corrupting the NGN accounting tuple");
        assert.equal(wrongCurrencyEvent.amountPaid, "103.00");

        const evolvingChargeFixture = await makeFixture(`evolving-charge-${randomUUID().slice(0, 8)}`, [5]);
        const evolvingChargeOrder = await commerce.checkout(`payment-evolving-charge-${randomUUID()}`, { ...payload, items: [{ variantId: evolvingChargeFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(evolvingChargeOrder.replay, false);
        if (evolvingChargeOrder.replay) assert.fail("evolving charge fixture must create a new order");
        const evolvingChargeReference = String(evolvingChargeOrder.data.orderReference);
        const evolvingChargeSession = "chk_evolving_charge";
        let evolvingChargeStatus: "processing" | "succeeded" = "processing";
        const evolvingChargePayments = new PaymentService(database, inventory, {
          ...gateway,
          initiateCheckout: async () => ({ providerSessionId: evolvingChargeSession, checkoutUrl: "https://sandbox-checkout.bachs.io/evolving-charge",
            expiresAt: new Date(Date.now() + 60_000), status: "open" }),
          getCheckoutSession: async () => ({ checkoutId: evolvingChargeSession, status: evolvingChargeStatus === "succeeded" ? "completed" : "open",
            paymentStatus: evolvingChargeStatus, amount: "100.00", currency: "NGN", reference: evolvingChargeReference,
            chargeId: "ch_evolving_charge", chargeStatus: evolvingChargeStatus,
            chargeAmount: evolvingChargeStatus === "succeeded" ? "102.00" : "0.00", chargeCurrency: "NGN" }),
          getPayment: async () => ({ paymentId: "ch_evolving_charge", checkoutId: evolvingChargeSession, status: evolvingChargeStatus, refundable: true,
            amount: "102.00", amountPaid: evolvingChargeStatus === "succeeded" ? "102.00" : "0.00", currency: "NGN",
            paymentMethod: "NGN_CARD", feeAmount: "2.00", feeCurrency: "NGN", merchantBearsCost: false, feePaidBy: "customer" }),
          normalizePaymentEvent: () => ({ eventId: "evt_evolving_charge_succeeded", type: "collection.succeeded", status: "succeeded" as const,
            providerSessionId: evolvingChargeSession, chargeId: "ch_evolving_charge", orderReference: evolvingChargeReference,
            amount: "100.00", currency: "NGN" }),
        } as never);
        await evolvingChargePayments.initiate(evolvingChargeReference, String(evolvingChargeOrder.data.paymentInitiationToken));
        assert.equal((await evolvingChargePayments.reconcilePending(1)).held, 1, "an unconfirmed charge is held while inquiry is still processing");
        const pendingCharge = (await pool.query("select status,provider_reference,confirmed_at from payment_attempts join orders on orders.id=payment_attempts.order_id where order_reference=$1", [evolvingChargeReference])).rows[0]!;
        assert.equal(pendingCharge.status, "on_hold");
        assert.equal(pendingCharge.provider_reference, "ch_evolving_charge");
        assert.equal(pendingCharge.confirmed_at, null, "processing status is not evidence of captured funds");
        evolvingChargeStatus = "succeeded";
        const evolvingChargeEvent = Buffer.from(JSON.stringify({ id: "evt_evolving_charge_succeeded", type: "collection.succeeded", data: {
          checkout_id: evolvingChargeSession, payment_id: "ch_evolving_charge", reference: evolvingChargeReference, amount: "100.00", currency: "NGN",
        } }));
        await evolvingChargePayments.receiveWebhook(evolvingChargeEvent, "signed-test-value", undefined);
        const evolvingSettlement = await evolvingChargePayments.reconcilePending(1);
        assert.equal(evolvingSettlement.succeeded, 1, "a later signed success event keeps the unresolved charge eligible for settlement");
        const evolvingSettled = (await pool.query(`select o.order_status,pa.status,sr.status as reservation_status,vs.on_hand,vs.reserved
          from orders o join payment_attempts pa on pa.order_id=o.id join stock_reservations sr on sr.order_id=o.id
          join variant_stock vs on vs.variant_id=sr.variant_id where o.order_reference=$1`, [evolvingChargeReference])).rows[0]!;
        assert.deepEqual(evolvingSettled, { order_status: "paid", status: "succeeded", reservation_status: "consumed", on_hand: 1, reserved: 0 });

        const retryRecoveryFixture = await makeFixture(`retry-recovery-${randomUUID().slice(0, 8)}`, [5]);
        const retryRecoveryOrder = await commerce.checkout(`payment-retry-recovery-${randomUUID()}`, { ...payload, items: [{ variantId: retryRecoveryFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(retryRecoveryOrder.replay, false);
        if (retryRecoveryOrder.replay) assert.fail("retry recovery fixture must create a new order");
        const retryRecoveryReference = String(retryRecoveryOrder.data.orderReference);
        const retryRecoveryInputs: unknown[] = [];
        let allowRetryRecoverySession = false;
        let retryRecoveryCheckoutStatus: "open" | "expired" = "open";
        const retryRecoveryGateway = {
          ...gateway,
          initiateCheckout: async (input: unknown) => {
            retryRecoveryInputs.push(input);
            if (!allowRetryRecoverySession) throw new ProviderError("Bachs", "ambiguous", true);
            return { providerSessionId: "chk_retry_recovered", checkoutUrl: "https://sandbox-checkout.bachs.io/recovered",
              expiresAt: new Date(Date.now() + 60_000), status: "open" };
          },
          getCheckoutSession: async (checkoutId: string) => ({ checkoutId, status: retryRecoveryCheckoutStatus, paymentStatus: retryRecoveryCheckoutStatus === "expired" ? "expired" : "none",
            amount: "100.00", currency: "NGN", reference: retryRecoveryReference }),
        };
        const retryRecoveryPayments = new PaymentService(database, inventory, retryRecoveryGateway as never);
        await assert.rejects(retryRecoveryPayments.initiate(retryRecoveryReference, String(retryRecoveryOrder.data.paymentInitiationToken)),
          (error: unknown) => statusCode(error) === 503);
        await pool.query(`update payment_attempts set reconcile_lease_token=$2,
            reconcile_lease_until=clock_timestamp()-interval '1 second'
          where order_id=(select id from orders where order_reference=$1)`, [retryRecoveryReference, randomUUID()]);
        allowRetryRecoverySession = true;
        const recoveredSession = await retryRecoveryPayments.retryVerifiedNoEffect(retryRecoveryReference, "reqlog_no_effect_01");
        assert.deepEqual(recoveredSession, { providerSessionId: "chk_retry_recovered" });
        assert.equal(retryRecoveryInputs.length, 2);
        assert.deepEqual(retryRecoveryInputs[0], retryRecoveryInputs[1], "manual recovery repeats the exact original request and idempotency identity");
        const retryPersisted = (await pool.query("select provider_session_id,status from payment_attempts join orders on orders.id=payment_attempts.order_id where order_reference=$1", [retryRecoveryReference])).rows[0]!;
        assert.deepEqual(retryPersisted, { provider_session_id: "chk_retry_recovered", status: "pending" });
        retryRecoveryCheckoutStatus = "expired";
        assert.ok((await retryRecoveryPayments.reconcilePending()).closed >= 1, "the recovered retry can be conclusively expired and released");

        const verifiedNoneFixture = await makeFixture(`verified-none-${randomUUID().slice(0, 8)}`, [5]);
        const verifiedNoneOrder = await commerce.checkout(`payment-verified-none-${randomUUID()}`, { ...payload, items: [{ variantId: verifiedNoneFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(verifiedNoneOrder.replay, false);
        if (verifiedNoneOrder.replay) assert.fail("verified no-session fixture must create a new order");
        const verifiedNoneReference = String(verifiedNoneOrder.data.orderReference);
        const lateNoSessionId = "chk_late_after_no_session";
        const verifiedNonePayments = new PaymentService(database, inventory, {
          ...gateway,
          initiateCheckout: async () => { throw new ProviderError("Bachs", "ambiguous", true); },
          getCheckoutSession: async () => ({ checkoutId: lateNoSessionId, status: "completed", paymentStatus: "succeeded",
            amount: "100.00", currency: "NGN", reference: verifiedNoneReference, chargeId: "ch_late_after_no_session",
            chargeStatus: "succeeded", chargeAmount: "102.00", chargeCurrency: "NGN" }),
          getPayment: async () => ({ paymentId: "ch_late_after_no_session", checkoutId: lateNoSessionId, status: "succeeded", refundable: true,
            amount: "102.00", amountPaid: "102.00", currency: "NGN", paymentMethod: "NGN_CARD", feeAmount: "2.00", feeCurrency: "NGN",
            merchantBearsCost: false, feePaidBy: "customer" }),
          normalizePaymentEvent: () => ({ eventId: "evt_late_after_no_session", type: "collection.succeeded", status: "succeeded" as const,
            providerSessionId: lateNoSessionId, chargeId: "ch_late_after_no_session", orderReference: verifiedNoneReference,
            amount: "100.00", currency: "NGN" }),
        } as never);
        await assert.rejects(verifiedNonePayments.initiate(verifiedNoneReference, String(verifiedNoneOrder.data.paymentInitiationToken)),
          (error: unknown) => statusCode(error) === 503);
        assert.deepEqual(await verifiedNonePayments.resolveVerifiedNoSession(verifiedNoneReference, "reqlog_no_session_02"), { closed: true });
        const verifiedNoneState = (await pool.query("select o.order_status,pa.status,vs.reserved from orders o join payment_attempts pa on pa.order_id=o.id join stock_reservations sr on sr.order_id=o.id join variant_stock vs on vs.variant_id=sr.variant_id where o.order_reference=$1", [verifiedNoneReference])).rows[0]!;
        assert.deepEqual(verifiedNoneState, { order_status: "cancelled", status: "failed", reserved: 0 });
        assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where action='payments.no_session_operator_confirmed' and details->>'evidenceRef'='reqlog_no_session_02'")).rows[0]!.count), 1);

        const staleDispatchFixture = await makeFixture(`stale-dispatch-${randomUUID().slice(0, 8)}`, [5]);
        const staleDispatchOrder = await commerce.checkout(`payment-stale-dispatch-${randomUUID()}`, { ...payload, items: [{ variantId: staleDispatchFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(staleDispatchOrder.replay, false);
        if (staleDispatchOrder.replay) assert.fail("stale dispatch fixture must create a new order");
        const staleDispatchReference = String(staleDispatchOrder.data.orderReference);
        let signalDispatchStarted!: () => void;
        let returnProviderSession!: (checkout: { providerSessionId: string; checkoutUrl: string; expiresAt: Date; status: "open" }) => void;
        const dispatchStarted = new Promise<void>((resolveDispatch) => { signalDispatchStarted = resolveDispatch; });
        const providerResponse = new Promise<{ providerSessionId: string; checkoutUrl: string; expiresAt: Date; status: "open" }>((resolveProvider) => {
          returnProviderSession = resolveProvider;
        });
        const staleDispatchPayments = new PaymentService(database, inventory, {
          ...gateway,
          initiateCheckout: async () => { signalDispatchStarted(); return providerResponse; },
        } as never);
        const staleDispatchPromise = staleDispatchPayments.initiate(staleDispatchReference, String(staleDispatchOrder.data.paymentInitiationToken));
        await dispatchStarted;
        await pool.query(`update payment_attempts set reconcile_lease_until=clock_timestamp()-interval '1 second'
          where order_id=(select id from orders where order_reference=$1)`, [staleDispatchReference]);
        assert.deepEqual(await staleDispatchPayments.resolveVerifiedNoSession(staleDispatchReference, "reqlog_stale_dispatch_01"), { closed: true });
        returnProviderSession({ providerSessionId: "chk_stale_dispatch_arrived", checkoutUrl: "https://sandbox-checkout.bachs.io/stale-dispatch",
          expiresAt: new Date(Date.now() + 60_000), status: "open" });
        await assert.rejects(staleDispatchPromise, (error: unknown) => statusCode(error) === 503,
          "a provider session returned after verified no-session closure must not be sent to the caller");
        const staleDispatchState = (await pool.query(`select o.order_status,pa.status,pa.provider_session_id,pa.confirmed_at,
            sr.status as reservation_status,vs.on_hand,vs.reserved from orders o join payment_attempts pa on pa.order_id=o.id
            join stock_reservations sr on sr.order_id=o.id join variant_stock vs on vs.variant_id=sr.variant_id
            where o.order_reference=$1`, [staleDispatchReference])).rows[0]!;
        assert.deepEqual(staleDispatchState, { order_status: "on_hold", status: "on_hold", provider_session_id: "chk_stale_dispatch_arrived",
          confirmed_at: null, reservation_status: "released", on_hand: 5, reserved: 0 });

        const lateNoSessionEvent = Buffer.from(JSON.stringify({ id: "evt_late_after_no_session", type: "collection.succeeded", data: {
          checkout_id: lateNoSessionId, payment_id: "ch_late_after_no_session", reference: verifiedNoneReference, amount: "100.00", currency: "NGN",
        } }));
        await verifiedNonePayments.receiveWebhook(lateNoSessionEvent, "signed-test-value", undefined);
        const lateNoSessionSettlement = await verifiedNonePayments.reconcilePending(1);
        assert.equal(lateNoSessionSettlement.held, 1, "late success after no-session closure is adopted for manual resolution");
        const lateNoSessionState = (await pool.query(`select o.order_status,pa.status,pa.provider_reference,sr.status as reservation_status,
            vs.on_hand,vs.reserved from orders o join payment_attempts pa on pa.order_id=o.id
            join stock_reservations sr on sr.order_id=o.id join variant_stock vs on vs.variant_id=sr.variant_id
            where o.order_reference=$1`, [verifiedNoneReference])).rows[0]!;
        assert.deepEqual(lateNoSessionState, { order_status: "on_hold", status: "on_hold", provider_reference: "ch_late_after_no_session",
          reservation_status: "released", on_hand: 5, reserved: 0 });

        const earlyFixture = await makeFixture(`early-webhook-${randomUUID().slice(0, 8)}`, [5]);
        const earlyOrder = await commerce.checkout(`payment-early-webhook-${randomUUID()}`, { ...payload, items: [{ variantId: earlyFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(earlyOrder.replay, false);
        if (earlyOrder.replay) assert.fail("new early-webhook order must return its token");
        const earlyReference = String(earlyOrder.data.orderReference);
        const earlySessionId = "chk_early_webhook";
        const earlyGateway = {
          ...gateway,
          initiateCheckout: async () => {
            const raw = Buffer.from(JSON.stringify({ id: "evt_early_webhook", type: "collection.succeeded", data: {
              checkout_id: earlySessionId, payment_id: "ch_early_webhook", reference: earlyReference, amount: "100.00", currency: "NGN",
            } }));
            await earlyPayments.receiveWebhook(raw, "signed-test-value", undefined);
            return { providerSessionId: earlySessionId, checkoutUrl: "https://sandbox-checkout.bachs.io/early-webhook",
              expiresAt: new Date(Date.now() + 60_000), status: "open" };
          },
          getCheckoutSession: async () => ({ checkoutId: earlySessionId, status: "completed", paymentStatus: "succeeded",
            amount: "100.00", currency: "NGN", reference: earlyReference, chargeId: "ch_early_webhook",
            chargeStatus: "succeeded", chargeAmount: "102.00", chargeCurrency: "NGN" }),
          getPayment: async () => ({ paymentId: "ch_early_webhook", checkoutId: earlySessionId, status: "succeeded", refundable: true,
            amount: "102.00", amountPaid: "102.00", currency: "NGN", paymentMethod: "NGN_CARD", feeAmount: "2.00", feeCurrency: "NGN",
            merchantBearsCost: false, feePaidBy: null }),
          normalizePaymentEvent: () => ({ eventId: "evt_early_webhook", type: "collection.succeeded", status: "succeeded" as const,
            providerSessionId: earlySessionId, chargeId: "ch_early_webhook", orderReference: earlyReference, amount: "100.00", currency: "NGN" }),
        };
        const earlyPayments = new PaymentService(database, inventory, earlyGateway as never);
        await earlyPayments.initiate(earlyReference, String(earlyOrder.data.paymentInitiationToken));
        const linkedEarlyEvent = (await pool.query<{ paymentAttemptId: string | null; status: string }>(
          `select e.payment_attempt_id as "paymentAttemptId",e.processing_status as status
           from provider_webhook_events e where e.provider_event_id='evt_early_webhook'`)).rows[0]!;
        assert.ok(linkedEarlyEvent.paymentAttemptId, "a webhook received before checkout binding is associated after session creation");
        assert.equal(linkedEarlyEvent.status, "processing");
        const earlySettlement = await earlyPayments.reconcilePending();
        assert.ok(earlySettlement.succeeded >= 1);
        assert.equal(Number((await pool.query("select count(*)::int as count from provider_webhook_events where provider_event_id='evt_early_webhook' and processing_status='processed'")).rows[0]!.count), 1);

        const recoveringFixture = await makeFixture(`recover-held-${randomUUID().slice(0, 8)}`, [5]);
        const recoveringOrder = await commerce.checkout(`payment-recover-held-${randomUUID()}`, { ...payload, items: [{ variantId: recoveringFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(recoveringOrder.replay, false);
        if (recoveringOrder.replay) assert.fail("new held-recovery order must return its token");
        const recoveringReference = String(recoveringOrder.data.orderReference);
        let recoveringState: "underpaid" | "succeeded" = "underpaid";
        const recoveringGateway = {
          ...gateway,
          initiateCheckout: async () => ({ providerSessionId: "chk_recover_held", checkoutUrl: "https://sandbox-checkout.bachs.io/recover-held",
            expiresAt: new Date(Date.now() + 60_000), status: "open" }),
          getCheckoutSession: async () => ({ checkoutId: "chk_recover_held", status: recoveringState === "succeeded" ? "completed" : "open",
            paymentStatus: recoveringState, amount: "100.00", currency: "NGN", reference: recoveringReference,
            ...(recoveringState === "succeeded" ? { chargeId: "ch_recover_held", chargeStatus: "succeeded", chargeAmount: "102.00", chargeCurrency: "NGN" } : {}) }),
          getPayment: async () => ({ paymentId: "ch_recover_held", checkoutId: "chk_recover_held", status: "succeeded", refundable: true,
            amount: "102.00", amountPaid: "102.00", currency: "NGN", paymentMethod: "NGN_CARD", feeAmount: "2.00", feeCurrency: "NGN",
            merchantBearsCost: false, feePaidBy: null }),
        };
        const recoveringPayments = new PaymentService(database, inventory, recoveringGateway as never);
        await recoveringPayments.initiate(recoveringReference, String(recoveringOrder.data.paymentInitiationToken));
        assert.ok((await recoveringPayments.reconcilePending()).held >= 1);
        assert.equal((await pool.query("select order_status from orders where order_reference=$1", [recoveringReference])).rows[0]!.order_status, "on_hold");
        recoveringState = "succeeded";
        assert.ok((await recoveringPayments.reconcilePending()).succeeded >= 1,
          "a later exact success resolves an underpayment hold while its stock reservation remains active");
        assert.equal((await pool.query("select order_status from orders where order_reference=$1", [recoveringReference])).rows[0]!.order_status, "paid");
        const recovered = (await pool.query<{ orderStatus: string; paymentStatus: string; reservationStatus: string }>(
          `select o.order_status as "orderStatus",pa.status as "paymentStatus",sr.status as "reservationStatus"
           from orders o join payment_attempts pa on pa.order_id=o.id join stock_reservations sr on sr.order_id=o.id
           where o.order_reference=$1`, [recoveringReference])).rows[0]!;
        assert.deepEqual(recovered, { orderStatus: "paid", paymentStatus: "succeeded", reservationStatus: "consumed" });

        const expiringHeldFixture = await makeFixture(`expire-held-${randomUUID().slice(0, 8)}`, [5]);
        const expiringHeldOrder = await commerce.checkout(`payment-expire-held-${randomUUID()}`, { ...payload, items: [{ variantId: expiringHeldFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(expiringHeldOrder.replay, false);
        if (expiringHeldOrder.replay) assert.fail("new held-expiry order must return its token");
        const expiringHeldReference = String(expiringHeldOrder.data.orderReference);
        let expiringHeldState: "underpaid" | "expired" = "underpaid";
        const expiringHeldGateway = {
          ...gateway,
          initiateCheckout: async () => ({ providerSessionId: "chk_expire_held", checkoutUrl: "https://sandbox-checkout.bachs.io/expire-held",
            expiresAt: new Date(Date.now() + 60_000), status: "open" }),
          getCheckoutSession: async () => ({ checkoutId: "chk_expire_held", status: expiringHeldState === "expired" ? "expired" : "open",
            paymentStatus: expiringHeldState === "expired" ? "requires_payment_method" : "underpaid",
            amount: "100.00", currency: "NGN", reference: expiringHeldReference }),
          getPayment: async () => { throw new Error("an unpaid checkout must not query a charge"); },
        };
        const expiringHeldPayments = new PaymentService(database, inventory, expiringHeldGateway as never);
        await expiringHeldPayments.initiate(expiringHeldReference, String(expiringHeldOrder.data.paymentInitiationToken));
        assert.ok((await expiringHeldPayments.reconcilePending()).held >= 1);
        expiringHeldState = "expired";
        assert.ok((await expiringHeldPayments.reconcilePending()).closed >= 1,
          "a terminal no-funds checkout releases reservations and cancels a held order");
        const heldClosure = (await pool.query<{ orderStatus: string; paymentStatus: string; reservationStatus: string; reserved: number }>(
          `select o.order_status as "orderStatus",pa.status as "paymentStatus",sr.status as "reservationStatus",vs.reserved
           from orders o join payment_attempts pa on pa.order_id=o.id join stock_reservations sr on sr.order_id=o.id
           join variant_stock vs on vs.variant_id=sr.variant_id where o.order_reference=$1`, [expiringHeldReference])).rows[0]!;
        assert.deepEqual(heldClosure, { orderStatus: "cancelled", paymentStatus: "cancelled", reservationStatus: "released", reserved: 0 });

        const rejectedFixture = await makeFixture(`rejected-payment-${randomUUID().slice(0, 8)}`, [5]);
        const rejectedOrder = await commerce.checkout(`payment-rejected-${randomUUID()}`, { ...payload, items: [{ variantId: rejectedFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(rejectedOrder.replay, false);
        if (rejectedOrder.replay) assert.fail("new rejected payment order must return its token");
        const rejectedReference = String(rejectedOrder.data.orderReference);
        const rejectedToken = String(rejectedOrder.data.paymentInitiationToken);
        const rejectingGateway = {
          ...gateway,
          initiateCheckout: async () => { throw new ProviderError("Bachs", "permission", false); },
        };
        const rejectingPayments = new PaymentService(database, inventory, rejectingGateway as never);
        await assert.rejects(rejectingPayments.initiate(rejectedReference, rejectedToken), (error: unknown) => statusCode(error) === 503);
        const rejectedState = (await pool.query<{ orderStatus: string; paymentStatus: string; reservationStatus: string; reserved: number }>(
          `select o.order_status as "orderStatus",pa.status as "paymentStatus",sr.status as "reservationStatus",vs.reserved
           from orders o join payment_attempts pa on pa.order_id=o.id join stock_reservations sr on sr.order_id=o.id
           join variant_stock vs on vs.variant_id=sr.variant_id where o.order_reference=$1`, [rejectedReference])).rows[0]!;
        assert.deepEqual(rejectedState, { orderStatus: "cancelled", paymentStatus: "failed", reservationStatus: "released", reserved: 0 },
          "a conclusive provider permission rejection closes the order and releases its reservation");

        const fairFixture1 = await makeFixture(`fair-payment-a-${randomUUID().slice(0, 8)}`, [5]);
        const fairFixture2 = await makeFixture(`fair-payment-b-${randomUUID().slice(0, 8)}`, [5]);
        const fairOrder1 = await commerce.checkout(`payment-fair-a-${randomUUID()}`, { ...payload, items: [{ variantId: fairFixture1.variantIds[0]!, quantity: 4 }] });
        const fairOrder2 = await commerce.checkout(`payment-fair-b-${randomUUID()}`, { ...payload, items: [{ variantId: fairFixture2.variantIds[0]!, quantity: 4 }] });
        assert.equal(fairOrder1.replay, false);
        assert.equal(fairOrder2.replay, false);
        if (fairOrder1.replay || fairOrder2.replay) assert.fail("fairness fixtures must create new orders");
        const fairReference1 = String(fairOrder1.data.orderReference);
        const fairReference2 = String(fairOrder2.data.orderReference);
        const fairSession1 = `chk_fair_${fairReference1}`;
        const fairSession2 = `chk_fair_${fairReference2}`;
        const fairGateway = {
          ...gateway,
          initiateCheckout: async (input: { orderReference: string }) => {
            const providerSessionId = `chk_fair_${input.orderReference}`;
            return { providerSessionId, checkoutUrl: `https://sandbox-checkout.bachs.io/${providerSessionId}`,
              expiresAt: new Date(Date.now() + 60_000), status: "open" };
          },
          getCheckoutSession: async (checkoutId: string) => {
            const isPaid = checkoutId === fairSession2;
            return { checkoutId, status: isPaid ? "completed" : "open", paymentStatus: isPaid ? "succeeded" : "open",
              amount: "100.00", currency: "NGN", reference: isPaid ? fairReference2 : fairReference1,
              ...(isPaid ? { chargeId: "ch_fair_second", chargeStatus: "succeeded", chargeAmount: "100.00", chargeCurrency: "NGN" } : {}) };
          },
          getPayment: async () => ({ paymentId: "ch_fair_second", checkoutId: fairSession2, status: "succeeded", refundable: true,
            amount: "100.00", amountPaid: "100.00", currency: "NGN", paymentMethod: "NGN_CARD", feeAmount: "2.00", feeCurrency: "NGN",
            merchantBearsCost: false, feePaidBy: "merchant" }),
        };
        const fairPayments = new PaymentService(database, inventory, fairGateway as never);
        await fairPayments.initiate(fairReference1, String(fairOrder1.data.paymentInitiationToken));
        await fairPayments.initiate(fairReference2, String(fairOrder2.data.paymentInitiationToken));
        await pool.query(`update payment_attempts set reconcile_lease_token=$1,
            reconcile_lease_until=clock_timestamp()+interval '5 minutes'
          where provider='bachs' and provider_session_id is not null and order_id not in
            (select id from orders where order_reference=any($2::text[]))`, [randomUUID(), [fairReference1, fairReference2]]);
        const firstFairScan = await fairPayments.reconcilePending(1);
        assert.equal(firstFairScan.scanned, 1);
        assert.equal(firstFairScan.succeeded, 0, "first, older open checkout gets its initial scan");
        const secondFairScan = await fairPayments.reconcilePending(1);
        assert.equal(secondFairScan.scanned, 1);
        assert.equal(secondFairScan.succeeded, 1, "a repeated bounded scan advances to the newer successful payment");
        assert.equal((await pool.query("select order_status from orders where order_reference=$1", [fairReference2])).rows[0]!.order_status, "paid");

        const ambiguousFixture = await makeFixture(`ambiguous-payment-${randomUUID().slice(0, 8)}`, [5]);
        const ambiguousOrder = await commerce.checkout(`payment-ambiguous-${randomUUID()}`, { ...payload, items: [{ variantId: ambiguousFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(ambiguousOrder.replay, false);
        if (ambiguousOrder.replay) assert.fail("new ambiguous payment order must return its token");
        const ambiguousReference = String(ambiguousOrder.data.orderReference);
        const ambiguousToken = String(ambiguousOrder.data.paymentInitiationToken);
        let ambiguousProviderCalls = 0;
        let sessionState: "open" | "expired" | "succeeded" = "open";
        const ambiguousGateway = {
          ...gateway,
          initiateCheckout: async () => { ambiguousProviderCalls += 1; throw new ProviderError("Bachs", "ambiguous", true); },
          getCheckoutSession: async (checkoutId: string) => checkoutId === fairSession1 ? ({
            checkoutId, status: "expired", paymentStatus: "expired", amount: "100.00", currency: "NGN", reference: fairReference1,
          }) : ({
            checkoutId, status: sessionState === "succeeded" ? "completed" : sessionState,
            paymentStatus: sessionState === "succeeded" ? "succeeded" : sessionState === "expired" ? "expired" : "open",
            amount: "100.00", currency: "NGN", reference: ambiguousReference,
            ...(sessionState === "succeeded" ? { chargeId: "ch_late_success", chargeStatus: "succeeded", chargeAmount: "102.00", chargeCurrency: "NGN" } : {}),
          }),
          getPayment: async () => sessionState === "succeeded" ? ({ paymentId: "ch_late_success", checkoutId: "chk_operator_adopted", status: "succeeded", refundable: true,
            amount: "102.00", amountPaid: "102.00", currency: "NGN", paymentMethod: "NGN_CARD", feeAmount: "2.00", feeCurrency: "NGN",
            merchantBearsCost: false, feePaidBy: "customer" }) : (() => { throw new Error("an unpaid checkout must not query a charge"); })(),
          normalizePaymentEvent: () => ({ eventId: "evt_late_success", type: "collection.succeeded", status: "succeeded" as const,
            providerSessionId: "chk_operator_adopted", chargeId: "ch_late_success", orderReference: ambiguousReference,
            amount: "100.00", currency: "NGN" }),
        };
        const ambiguousPayments = new PaymentService(database, inventory, ambiguousGateway as never);
        await assert.rejects(ambiguousPayments.initiate(ambiguousReference, ambiguousToken), (error: unknown) => statusCode(error) === 503);
        assert.equal(ambiguousProviderCalls, 1);
        assert.equal(Number((await pool.query("select reserved from variant_stock where variant_id=$1", [ambiguousFixture.variantIds[0]])).rows[0]!.reserved), 4,
          "ambiguous provider outcome keeps the stock reservation held");
        const reportedAmbiguous = await ambiguousPayments.listAmbiguousInitiations(0);
        assert.ok(reportedAmbiguous.some((attempt) => attempt.orderReference === ambiguousReference),
          "dispatches without persisted sessions are durably visible to operators");
        assert.deepEqual(await ambiguousPayments.adoptKnownSession(ambiguousReference, "chk_operator_adopted", "reqlog_existing_session_01"), { adopted: true });
        await ambiguousPayments.initiate(ambiguousReference, ambiguousToken);
        assert.equal(ambiguousProviderCalls, 1, "resuming an adopted unknown session never blindly repeats POST");
        await ambiguousPayments.reconcilePending();
        assert.equal(Number((await pool.query("select reserved from variant_stock where variant_id=$1", [ambiguousFixture.variantIds[0]])).rows[0]!.reserved), 4,
          "an open checkout cannot release its reservation");
        sessionState = "expired";
        const closure = await ambiguousPayments.reconcilePending();
        assert.equal(closure.closed, 1, "only a provider-confirmed terminal checkout releases stock");
        const released = (await pool.query<{ checkoutStatus: string; orderStatus: string; paymentStatus: string; reservationStatus: string; reserved: number }>(
          `select ca.status as "checkoutStatus",o.order_status as "orderStatus",pa.status as "paymentStatus",
                  sr.status as "reservationStatus",vs.reserved
           from orders o join checkout_attempts ca on ca.id=o.checkout_attempt_id
           join payment_attempts pa on pa.order_id=o.id join stock_reservations sr on sr.order_id=o.id
           join variant_stock vs on vs.variant_id=sr.variant_id where o.order_reference=$1`, [ambiguousReference])).rows[0]!;
        assert.deepEqual(released, { checkoutStatus: "expired", orderStatus: "cancelled", paymentStatus: "cancelled", reservationStatus: "released", reserved: 0 });
        const lateEvent = Buffer.from(JSON.stringify({ id: "evt_late_success", type: "collection.succeeded", data: {
          checkout_id: "chk_operator_adopted", payment_id: "ch_late_success", reference: ambiguousReference,
          amount: "100.00", currency: "NGN",
        } }));
        assert.deepEqual(await ambiguousPayments.receiveWebhook(lateEvent, "signed-test-value", undefined), { accepted: true, duplicate: false });
        const staleCancelledInquiry = await ambiguousPayments.reconcilePending();
        assert.equal(staleCancelledInquiry.closed, 0);
        assert.notEqual((await pool.query("select processing_status from provider_webhook_events where provider_event_id='evt_late_success'")).rows[0]!.processing_status,
          "processed", "a signed success event cannot be acknowledged using a stale expired session snapshot");
        sessionState = "succeeded";
        const lateResult = await ambiguousPayments.reconcilePending();
        assert.equal(lateResult.held, 1, "a captured payment without an active reservation is reported as held");
        assert.equal(lateResult.succeeded, 0, "a manual financial hold is not reported as a normal paid order");
        const lateState = (await pool.query<{ checkoutStatus: string; orderStatus: string; paymentStatus: string; reservationStatus: string; reserved: number; providerReference: string; providerAmountPaid: string; providerCurrency: string; providerRefundable: boolean; providerPaymentMethod: string }>(
          `select ca.status as "checkoutStatus",o.order_status as "orderStatus",pa.status as "paymentStatus",
                  sr.status as "reservationStatus",vs.reserved,pa.provider_reference as "providerReference",
                  pa.provider_amount_paid as "providerAmountPaid",pa.provider_currency as "providerCurrency",
                  pa.provider_is_refundable as "providerRefundable",pa.provider_payment_method as "providerPaymentMethod"
           from orders o join checkout_attempts ca on ca.id=o.checkout_attempt_id
           join payment_attempts pa on pa.order_id=o.id join stock_reservations sr on sr.order_id=o.id
           join variant_stock vs on vs.variant_id=sr.variant_id where o.order_reference=$1`, [ambiguousReference])).rows[0]!;
        assert.deepEqual(lateState, { checkoutStatus: "expired", orderStatus: "on_hold", paymentStatus: "on_hold",
          reservationStatus: "released", reserved: 0, providerReference: "ch_late_success", providerAmountPaid: "102.00",
          providerCurrency: "NGN", providerRefundable: true, providerPaymentMethod: "NGN_CARD" },
          "a late successful collection is surfaced for manual resolution without reopening released stock");
        assert.equal(Number((await pool.query("select count(*)::int as count from provider_webhook_events where provider_event_id='evt_late_success' and processing_status='processed'")).rows[0]!.count), 1);
        assert.equal(Number((await pool.query("select count(*)::int as count from payment_events where payment_attempt_id=(select payment_attempts.id from payment_attempts join orders on orders.id=payment_attempts.order_id where order_reference=$1) and event_type='late_or_unreserved_success'", [ambiguousReference])).rows[0]!.count), 1);
        const repeatedLateScan = await ambiguousPayments.reconcilePending();
        assert.equal(repeatedLateScan.scanned, 0, "recorded captured-funds holds leave automatic reconciliation");
        assert.equal(repeatedLateScan.succeeded, 0);
        assert.equal(repeatedLateScan.held, 0, "an already recorded captured-funds hold is an idempotent no-op");
        assert.equal(Number((await pool.query("select count(*)::int as count from payment_events where payment_attempt_id=(select payment_attempts.id from payment_attempts join orders on orders.id=payment_attempts.order_id where order_reference=$1) and event_type='late_or_unreserved_success'", [ambiguousReference])).rows[0]!.count), 1);
        sessionState = "expired";
        const staleExpiredScan = await ambiguousPayments.reconcilePending();
        assert.equal(staleExpiredScan.scanned, 0, "a durable captured-funds hold is not retried as an unpaid checkout");
        const afterStaleExpiry = (await pool.query("select order_status from orders where order_reference=$1", [ambiguousReference])).rows[0]!.order_status;
        assert.equal(afterStaleExpiry, "on_hold", "an expiry observation cannot cancel a previously confirmed captured-funds hold");
      });

      await catalogue.adminProductUpdate(fixture.productId, { name: "Product renamed after checkout" });
      await pool.query("update product_variants set price_kobo=9900 where id=$1", [fixture.variantIds[0]]);
      const afterProductEdit = await commerce.guestOrder(orderReference, rawToken) as {
        items: Array<{ productName: string; sku: string; unitPrice: { amountKobo: number } }>;
      };
      const originalItem = afterProductEdit.items.find((item) => item.sku === `INV-${fixtureSlug}-0`);
      assert.ok(originalItem, "the edited variant retains its original snapshot SKU");
      assert.equal(originalItem.unitPrice.amountKobo, 2500,
        "catalogue price changes do not rewrite the edited order item snapshot");
      assert.match(originalItem.productName, /^Inventory guest-/);

      const rollbackKey = `guest-rollback-${randomUUID()}`;
      const rollbackFixture = await makeFixture(`guest-rollback-${randomUUID().slice(0, 8)}`, [3]);
      const rollbackPayload = { ...payload, items: [{ variantId: rollbackFixture.variantIds[0]!, quantity: 1 }] };
      await assert.rejects(commerce.checkout(rollbackKey, { ...rollbackPayload, acceptedPolicyVersionId: randomUUID() }), (error: unknown) => statusCode(error) === 409);
      assert.equal(Number((await pool.query("select count(*)::int as count from checkout_attempts where idempotency_key=$1", [rollbackKey])).rows[0]!.count), 0,
        "stale policy rolls back the newly claimed idempotency row");
      const retryAfterRollback = await commerce.checkout(rollbackKey, rollbackPayload);
      assert.equal(retryAfterRollback.replay, false, "rolled-back checkout key is safely reusable");

      const concurrentFixture = await makeFixture(`guest-race-${randomUUID().slice(0, 8)}`, [1]);
      const concurrentPayload = {
        ...payload,
        items: [{ variantId: concurrentFixture.variantIds[0]!, quantity: 1 }],
        customer: { ...customer, email: `race-${randomUUID()}@example.invalid` },
      };
      const sameKey = `guest-concurrent-${randomUUID()}`;
      const duplicateResults = await Promise.allSettled([
        commerce.checkout(sameKey, concurrentPayload),
        commerce.checkout(sameKey, concurrentPayload),
      ]);
      assert.equal(duplicateResults.filter((result) => result.status === "fulfilled" && !result.value.replay).length, 1,
        "concurrent same-key requests create one order");
      assert.equal(Number((await pool.query("select count(*)::int as count from checkout_attempts where idempotency_key=$1", [sameKey])).rows[0]!.count), 1);
      assert.equal(Number((await pool.query("select count(*)::int as count from stock_reservations r join checkout_attempts c on c.id=r.checkout_attempt_id where c.idempotency_key=$1", [sameKey])).rows[0]!.count), 0);

      const stockRaceFixture = await makeFixture(`guest-stock-${randomUUID().slice(0, 8)}`, [1]);
      const stockRace = await Promise.allSettled([
        commerce.checkout(`stock-race-a-${randomUUID()}`, { ...payload, items: [{ variantId: stockRaceFixture.variantIds[0]!, quantity: 1 }] }),
        commerce.checkout(`stock-race-b-${randomUUID()}`, { ...payload, items: [{ variantId: stockRaceFixture.variantIds[0]!, quantity: 1 }] }),
      ]);
      assert.equal(stockRace.filter((result) => result.status === "fulfilled" && !result.value.replay).length, 2,
        "unpaid orders may both pass an availability check for the same final unit");
      assert.equal(Number((await pool.query("select reserved from variant_stock where variant_id=$1", [stockRaceFixture.variantIds[0]])).rows[0]!.reserved), 0);
      assert.equal(Number((await pool.query("select count(*)::int as count from stock_reservations where variant_id=$1", [stockRaceFixture.variantIds[0]])).rows[0]!.count), 0);
      assert.equal(Number((await pool.query("select on_hand from variant_stock where variant_id=$1", [stockRaceFixture.variantIds[0]])).rows[0]!.on_hand), 1);

      const denied = new CommerceService(database, inventory, policyService, { authorize: async () => null });
      await assert.rejects(denied.rotateGuestOrderToken(orderReference, "verified support case"), (error: unknown) => statusCode(error) === 403,
        "unwired support authorization fails closed");
      const rotated = await commerce.rotateGuestOrderToken(orderReference, "support-case-opaque-id");
      assert.equal(rotated.token.length, 43);
      const rotatedTokenLifetimeSeconds = Math.round((rotated.expiresAt.getTime() - Date.now()) / 1000);
      assert.ok(rotatedTokenLifetimeSeconds >= 7_775_998 && rotatedTokenLifetimeSeconds <= 7_776_000);
      await assert.rejects(commerce.guestOrder(orderReference, rawToken), (error: unknown) => statusCode(error) === 404,
        "rotation invalidates the previous token");
      assert.equal((await commerce.guestOrder(orderReference, rotated.token) as { orderReference: string }).orderReference, orderReference);
      const corrected = await commerce.correctGuestOrderDetails(orderReference,
        { email: "corrected@example.invalid", deliveryAddress: { line1: "11 New Road", city: "Abuja", state: "FCT", country: "NG" } },
        "CUSTOMER_CORRECTION", "support-case-opaque-id");
      assert.deepEqual(corrected.changedFields.sort(), ["deliveryAddress", "email"]);
      const afterCorrection = (await pool.query<{ total: string; acceptedPolicyContent: string }>(
        "select product_total_kobo::text as total,accepted_policy_content as \"acceptedPolicyContent\" from orders where id=$1", [persisted.id])).rows[0]!;
      assert.equal(afterCorrection.total, "7500");
      assert.equal(afterCorrection.acceptedPolicyContent, currentPolicy.content);
      assert.equal(Number((await pool.query("select count(*)::int as count from order_items where order_id=$1", [persisted.id])).rows[0]!.count), 2);
      const recoveryAudit = (await pool.query<{ details: { verificationId?: string; changedFields?: string[] }; action: string }>(
        `select action,details from audit_events where entity_id=$1 and action like 'guest_order.%' order by occurred_at`, [persisted.id])).rows;
      assert.ok(recoveryAudit.some((event) => event.action === "guest_order.details_corrected" && event.details.changedFields?.includes("email")));
      assert.ok(recoveryAudit.every((event) => !JSON.stringify(event.details).includes("corrected@example.invalid")),
        "recovery and correction audit data must not contain customer PII or raw tokens");
      await commerce.revokeGuestOrderToken(orderReference, "support-case-opaque-id");
      await assert.rejects(commerce.guestOrder(orderReference, rotated.token), (error: unknown) => statusCode(error) === 404);

      const nearExpiryToken = randomBytes(32).toString("base64url");
      const nearExpiryHash = createHash("sha256").update(nearExpiryToken).digest("hex");
      await pool.query(
        `with tick as (select statement_timestamp() as now_at)
         insert into guest_order_tokens (order_id,token_hash,issued_at,expires_at)
         select $1,$2,tick.now_at-interval '2160 hours'+interval '3 seconds',tick.now_at+interval '3 seconds' from tick`,
        [persisted.id, nearExpiryHash],
      );
      assert.equal((await commerce.guestOrder(orderReference, nearExpiryToken) as { orderReference: string }).orderReference, orderReference,
        "guest token remains valid immediately before its 90-day expiry");
      await pool.query("select pg_sleep(3.05)");
      await assert.rejects(commerce.guestOrder(orderReference, nearExpiryToken), (error: unknown) => statusCode(error) === 404,
        "guest token is rejected at and after its absolute expiry");
      await pool.query("update guest_order_tokens set revoked_at=clock_timestamp() where token_hash=$1", [nearExpiryHash]);

      const atBoundaryToken = randomBytes(32).toString("base64url");
      const atBoundaryHash = createHash("sha256").update(atBoundaryToken).digest("hex");
      const boundaryToken = (await pool.query<{ lifetime: string }>(
        `with tick as (select statement_timestamp() as now_at)
         insert into guest_order_tokens (order_id,token_hash,issued_at,expires_at)
         select $1,$2,tick.now_at-interval '2160 hours',tick.now_at from tick
         returning extract(epoch from expires_at-issued_at)::text as lifetime`, [persisted.id, atBoundaryHash])).rows[0]!;
      assert.equal(boundaryToken.lifetime, "7776000.000000");
      await assert.rejects(commerce.guestOrder(orderReference, atBoundaryToken), (error: unknown) => statusCode(error) === 404,
        "the strict expires_at > statement_timestamp check denies a token at its expiry boundary");

      const correctionDenied = new CommerceService(database, inventory, policyService, { authorize: async () => null });
      await assert.rejects(correctionDenied.correctGuestOrderDetails(orderReference, { phone: "+2348000000001" }, "CONTACT_FIX", "case"),
        (error: unknown) => statusCode(error) === 403, "unauthorized corrections fail closed");
    });

    await t.test("failure after token insertion rolls the complete checkout back", async () => {
      const fixture = await makeFixture(`guest-rollback-late-${randomUUID().slice(0, 8)}`, [2]);
      const database = drizzle(pool, { schema: commerceSchema });
      const currentPolicy = await policyService.current();
      const commerce = new CommerceService(database, inventory, policyService, { authorize: async () => null });
      const key = `guest-late-rollback-${randomUUID()}`;
      const customer = {
        name: "Rollback Guest",
        email: `rollback-${randomUUID()}@example.invalid`,
        phone: "+2348000000000",
        deliveryAddress: { line1: "1 Test Road", city: "Lagos", state: "Lagos", country: "NG" },
      };

      await pool.query(`create or replace function cod395_fail_token_issue_audit() returns trigger language plpgsql as $$
        begin
          if new.action = 'guest_order_token.issued' then
            raise exception 'forced COD-395 rollback after token insertion';
          end if;
          return new;
        end;
      $$`);
      await pool.query("drop trigger if exists cod395_fail_token_issue_audit_trigger on audit_events");
      await pool.query(`create trigger cod395_fail_token_issue_audit_trigger before insert on audit_events
        for each row execute function cod395_fail_token_issue_audit()`);
      try {
        await assert.rejects(commerce.checkout(key, {
          items: [{ variantId: fixture.variantIds[0]!, quantity: 1 }],
          customer,
          acceptedPolicyVersionId: currentPolicy.versionId,
          policyAccepted: true,
        }));
      } finally {
        await pool.query("drop trigger if exists cod395_fail_token_issue_audit_trigger on audit_events");
        await pool.query("drop function if exists cod395_fail_token_issue_audit()");
      }
      assert.equal(Number((await pool.query("select count(*)::int as count from checkout_attempts where idempotency_key=$1", [key])).rows[0]!.count), 0);
      assert.equal(Number((await pool.query("select count(*)::int as count from orders where checkout_attempt_id in (select id from checkout_attempts where idempotency_key=$1)", [key])).rows[0]!.count), 0);
      assert.equal(Number((await pool.query("select count(*)::int as count from stock_reservations where checkout_attempt_id in (select id from checkout_attempts where idempotency_key=$1)", [key])).rows[0]!.count), 0);
      assert.equal(Number((await pool.query(`select count(*)::int as count from guest_order_tokens t
        join orders o on o.id=t.order_id join checkout_attempts ca on ca.id=o.checkout_attempt_id where ca.idempotency_key=$1`, [key])).rows[0]!.count), 0);
      assert.equal(Number((await pool.query(`select count(*)::int as count from payment_attempts pa
        join orders o on o.id=pa.order_id join checkout_attempts ca on ca.id=o.checkout_attempt_id where ca.idempotency_key=$1`, [key])).rows[0]!.count), 0);
      assert.equal(Number((await pool.query("select count(*)::int as count from email_outbox where recipient=$1", [customer.email])).rows[0]!.count), 0);
      assert.equal(Number((await pool.query("select reserved from variant_stock where variant_id=$1", [fixture.variantIds[0]])).rows[0]!.reserved), 0,
        "stock remains untouched when a later audit insert fails");
    });

    await t.test("checkout serializes catalogue price changes and both policy publication orders", async () => {
      const database = drizzle(pool, { schema: commerceSchema });
      const catalogue = new CatalogueService(database);
      const commerce = new CommerceService(database, inventory, policyService, { authorize: async () => null });
      const fixture = await makeFixture(`guest-locks-${randomUUID().slice(0, 8)}`, [3]);
      const customer = {
        name: "Lock Order Guest",
        email: `lock-${randomUUID()}@example.invalid`,
        phone: "+2348000000000",
        deliveryAddress: { line1: "2 Test Road", city: "Lagos", state: "Lagos", country: "NG" },
      };
      await pool.query("drop trigger if exists cod395_pause_order_insert on orders");
      await pool.query("drop function if exists cod395_pause_order_insert()");
      await pool.query("drop trigger if exists cod395_pause_variant_update on product_variants");
      await pool.query("drop function if exists cod395_pause_variant_update()");
      await pool.query(`create or replace function cod395_pause_order_insert() returns trigger language plpgsql as $$
        begin
          perform pg_sleep(0.8);
          return new;
        end;
      $$`);
      await pool.query(`create trigger cod395_pause_order_insert before insert on orders
        for each row execute function cod395_pause_order_insert()`);
      await pool.query(`create or replace function cod395_pause_variant_update() returns trigger language plpgsql as $$
        begin
          perform pg_sleep(0.8);
          return new;
        end;
      $$`);
      await pool.query(`create trigger cod395_pause_variant_update before update of price_kobo on product_variants
        for each row execute function cod395_pause_variant_update()`);
      try {
        const initialPolicy = await policyService.current();
        const firstKey = `price-lock-${randomUUID()}`;
        const priceUpdate = catalogue.adminVariantUpdate(fixture.variantIds[0]!, { priceKobo: 9700 });
        await waitForPostgresWaitEvent(pool, "PgSleep", "%update product_variants set%");
        const firstCheckoutPromise = commerce.checkout(firstKey, {
          items: [{ variantId: fixture.variantIds[0]!, quantity: 1 }], customer,
          acceptedPolicyVersionId: initialPolicy.versionId, policyAccepted: true,
        });
        await waitForLockWaiters(pool, 1, "from product_variants where id=$1 for share");
        await priceUpdate;
        const firstCheckout = await firstCheckoutPromise;
        if (firstCheckout.replay) assert.fail("catalogue lock checkout must create a new order");
        const firstOrder = (await pool.query<{ id: string; acceptedPolicyVersionId: string }>(
          "select id,accepted_policy_version_id as \"acceptedPolicyVersionId\" from orders where order_reference=$1",
          [firstCheckout.data.orderReference])).rows[0]!;
        assert.equal(firstOrder.acceptedPolicyVersionId, initialPolicy.versionId);
        assert.equal((await pool.query("select unit_price_kobo::text as price from order_items where order_id=$1", [firstOrder.id])).rows[0]!.price, "9700",
          "checkout waits for a concurrent catalogue price update and snapshots its committed value");
        assert.equal((await pool.query("select price_kobo::text as price from product_variants where id=$1", [fixture.variantIds[0]])).rows[0]!.price, "9700");

        const oldPolicy = await policyService.current();
        let markPublisherReady!: () => void;
        let allowPublisherCommit!: () => void;
        const publisherReady = new Promise<void>((resolve) => { markPublisherReady = resolve; });
        const publisherCanCommit = new Promise<void>((resolve) => { allowPublisherCommit = resolve; });
        const publisher = database.transaction(async (tx) => {
          const published = await policyService.publishVersionInTransaction(tx, "COD-395 publication wins first", adminId);
          markPublisherReady();
          await publisherCanCommit;
          return published;
        });
        await publisherReady;
        const staleKey = `policy-publisher-first-${randomUUID()}`;
        const staleCheckout = commerce.checkout(staleKey, {
          items: [{ variantId: fixture.variantIds[0]!, quantity: 1 }], customer: { ...customer, email: `stale-${randomUUID()}@example.invalid` },
          acceptedPolicyVersionId: oldPolicy.versionId, policyAccepted: true,
        });
        try {
          await waitForLockWaiters(pool, 1, "from active_policy where id = 1 for share");
        } finally {
          allowPublisherCommit();
        }
        const publishedFirst = await publisher;
        await assert.rejects(staleCheckout, (error: unknown) => statusCode(error) === 409,
          "a checkout queued behind publication rejects the now-stale policy");
        assert.equal(Number((await pool.query("select count(*)::int as count from checkout_attempts where idempotency_key=$1", [staleKey])).rows[0]!.count), 0);

        const checkoutPolicy = await policyService.current();
        const checkoutFirstKey = `checkout-policy-first-${randomUUID()}`;
        const checkoutFirstPromise = commerce.checkout(checkoutFirstKey, {
          items: [{ variantId: fixture.variantIds[0]!, quantity: 1 }], customer: { ...customer, email: `first-${randomUUID()}@example.invalid` },
          acceptedPolicyVersionId: checkoutPolicy.versionId, policyAccepted: true,
        });
        await waitForPostgresWaitEvent(pool, "PgSleep", "%insert into orders%");
        const publisherWaiting = database.transaction((tx) => policyService.publishVersionInTransaction(tx, "COD-395 checkout commits first", adminId));
        await waitForLockWaiters(pool, 1, "from active_policy where id = 1 for update");
        const checkoutFirst = await checkoutFirstPromise;
        const publishedAfterCheckout = await publisherWaiting;
        if (checkoutFirst.replay) assert.fail("checkout-first publication race must create a new order");
        const checkoutFirstRow = (await pool.query<{ acceptedPolicyVersionId: string }>(
          "select accepted_policy_version_id as \"acceptedPolicyVersionId\" from orders where order_reference=$1",
          [checkoutFirst.data.orderReference])).rows[0]!;
        assert.equal(checkoutFirstRow.acceptedPolicyVersionId, checkoutPolicy.versionId,
          "checkout holding the shared policy lock commits its accepted version before the waiting publisher");
        assert.notEqual(publishedAfterCheckout.versionId, publishedFirst.versionId);
      } finally {
        await pool.query("drop trigger if exists cod395_pause_order_insert on orders");
        await pool.query("drop function if exists cod395_pause_order_insert()");
        await pool.query("drop trigger if exists cod395_pause_variant_update on product_variants");
        await pool.query("drop function if exists cod395_pause_variant_update()");
      }
    });
  });
});
