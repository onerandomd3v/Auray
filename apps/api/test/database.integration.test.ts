import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { test } from "node:test";
import { DatabaseReadinessService } from "../src/database/readiness.js";
import { CatalogueService, PRODUCT_CURSOR_MAX_LENGTH } from "../src/catalogue/catalogue.service.js";
import * as commerceSchema from "../src/database/schema.js";
import type { AddressInfo } from "node:net";
import { AppModule } from "../src/app.module.js";
import { createApiApplication } from "../src/main.js";

loadEnv({ path: resolve(process.cwd(), "../../.env.local") });

test("commerce migrations apply repeatedly and enforce database invariants", async (context) => {
  const connectionString = process.env.AURAY_TEST_DATABASE_URL;
  assert.ok(connectionString, "AURAY_TEST_DATABASE_URL is required for database integration tests");
  const target = new URL(connectionString);
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(target.hostname), "test database must be local");
  assert.equal(target.pathname, "/auray_test", "tests may only use the dedicated auray_test database");

  const pool = new Pool({ connectionString });
  context.after(async () => pool.end());
  const readiness = new DatabaseReadinessService(pool);
  assert.equal(await readiness.isReady(), true, "readiness should succeed against the isolated PostgreSQL test database");
  const db = drizzle(pool);
  const migrationsFolder = fileURLToPath(new URL("../drizzle", import.meta.url));

  await migrate(db, { migrationsFolder });
  await migrate(db, { migrationsFolder });
  await pool.query(`TRUNCATE TABLE
    active_policy, admin_sessions, admin_users, audit_events, checkout_attempts,
    delivery_payment_events, delivery_quotes, email_delivery_events, email_outbox,
    guest_order_tokens, order_items, orders, payment_attempts, payment_events,
    policy_drafts, policy_versions, product_categories, product_media, product_variants,
    products, provider_webhook_events, refund_attempts, refund_events, refund_requests,
    stock_reservations, store_settings, variant_stock CASCADE`);

  const { rows: tables } = await pool.query<{ count: string }>(
    "select count(*)::text as count from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'",
  );
  assert.equal(Number(tables[0]?.count), 27, "expected all commerce tables in public schema");

  const { rows: adminRows } = await pool.query<{ id: number }>(
    "insert into admin_users (email, password_hash) values ($1, $2) returning id",
    ["schema-test@example.invalid", "test-hash"],
  );
  const adminId = adminRows[0]!.id;
  const { rows: policyRows } = await pool.query<{ id: string }>(
    "insert into policy_versions (version_number, content, content_sha256, published_by) values (1, 'test policy', $1, $2) returning id",
    ["a".repeat(64), adminId],
  );
  const policyId = policyRows[0]!.id;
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
  const api=await createApiApplication(AppModule);
  try {
    await api.listen(0,"127.0.0.1");
    const address=api.getHttpServer().address() as AddressInfo;
    const base=`http://127.0.0.1:${address.port}`;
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
});
