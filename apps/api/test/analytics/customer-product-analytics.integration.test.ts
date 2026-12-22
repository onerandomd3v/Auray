import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Pool } from "pg";
import { CustomerAnalyticsService, type CustomerAnalyticsQueryable } from "../../src/analytics/queries/customer-analytics.service.js";
import { ProductAnalyticsService, type ProductAnalyticsQueryable } from "../../src/analytics/queries/product-analytics.service.js";

const ids = {
  customerA: "10000000-0000-4000-8000-000000000001",
  customerB: "10000000-0000-4000-8000-000000000002",
  customerC: "10000000-0000-4000-8000-000000000003",
  customerD: "10000000-0000-4000-8000-000000000004",
  productA: "20000000-0000-4000-8000-000000000010",
  productB: "20000000-0000-4000-8000-000000000020",
  productC: "20000000-0000-4000-8000-000000000030",
  productD: "20000000-0000-4000-8000-000000000040",
  productE: "20000000-0000-4000-8000-000000000050",
  variantA: "30000000-0000-4000-8000-000000000001",
  variantB: "30000000-0000-4000-8000-000000000002",
  variantC: "30000000-0000-4000-8000-000000000003",
  variantD: "30000000-0000-4000-8000-000000000004",
  variantE: "30000000-0000-4000-8000-000000000005",
  variantA2: "30000000-0000-4000-8000-000000000006",
} as const;

type PurchaseItem = {
  productId: string;
  variantId: string;
  name: string;
  sku: string;
  size: string;
  color: string;
  lineTotalKobo: bigint;
  quantity: number;
};

test("customer cohorts and gross product rankings use PostgreSQL financial facts without fan-out", async (context) => {
  const connectionString = process.env.AURAY_TEST_DATABASE_URL;
  assert.ok(connectionString, "AURAY_TEST_DATABASE_URL is required for PostgreSQL integration tests");
  const target = new URL(connectionString);
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(target.hostname), "test database must be local");
  assert.equal(target.pathname, "/auray_test", "Analytics integration tests may only use the dedicated auray_test database");

  const pool = new Pool({ connectionString, application_name: "auray-synthetic-integration-test", max: 1, statement_timeout: 10_000 });
  const client = await pool.connect();
  context.after(async () => {
    try { await client.query("rollback"); }
    finally { client.release(); await pool.end(); }
  });
  await client.query("begin");

  await client.query(`
    create temporary table orders(id uuid primary key,customer_id uuid,product_total_kobo bigint) on commit drop;
    create temporary table payment_attempts(
      id uuid primary key,order_id uuid,amount_kobo bigint,provider_reference text,confirmed_at timestamptz,
      status text,provider text,order_currency text,provider_currency text,provider_amount_unit text,
      provider_amount text,provider_amount_paid text,provider_fee_amount text,provider_fee_currency text,
      provider_merchant_bears_cost boolean,provider_fee_paid_by text,provider_session_id text
    ) on commit drop;
    create temporary table payment_events(payment_attempt_id uuid,event_type text,next_status text,details jsonb) on commit drop;
    create temporary table refund_requests(id uuid,payment_attempt_id uuid,amount_kobo bigint,status text,currency text) on commit drop;
    create temporary table refund_attempts(
      id uuid,refund_request_id uuid,provider text,status text,confirmed_at timestamptz,provider_currency text,
      provider_reference text,provider_refund_id text,provider_charge_id text,provider_amount text,refunded_amount text
    ) on commit drop;
    create temporary table refund_events(refund_request_id uuid,refund_attempt_id uuid,event_type text,status text,details jsonb) on commit drop;
    create temporary table order_items(
      id uuid primary key,order_id uuid,product_id uuid,variant_id uuid,product_name_snapshot text,
      sku_snapshot text,size_snapshot text,color_snapshot text,line_total_kobo bigint,quantity integer
    ) on commit drop;
    create temporary table products(id uuid primary key,name text,status text) on commit drop;
    create temporary table product_variants(id uuid primary key,product_id uuid,sku text,size text,color text,price_kobo bigint) on commit drop;
  `);
  await client.query("insert into products(id,name,status) values($1,'Renamed current product','archived'),($2,'Another current product','published')", [ids.productA, ids.productB]);
  await client.query("insert into product_variants(id,product_id,sku,size,color,price_kobo) values($1,$2,'CURRENT-SKU','XS','Black',1),($3,$4,'CURRENT-B-SKU','XS','Black',1)",
    [ids.variantA, ids.productA, ids.variantB, ids.productB]);

  const major = (kobo: bigint) => `${kobo / 100n}.${String(kobo % 100n).padStart(2, "0")}`;
  const makePurchase = async (input: {
    customerId: string | null;
    capturedAt: string;
    items: readonly PurchaseItem[];
    fullRefund?: boolean;
    partialRefundKobo?: bigint;
    duplicateReconciliation?: boolean;
  }) => {
    const orderId = randomUUID();
    const attemptId = randomUUID();
    const chargeId = `synthetic-charge-${randomUUID()}`;
    const sessionId = `synthetic-session-${randomUUID()}`;
    const totalKobo = input.items.reduce((total, item) => total + item.lineTotalKobo, 0n);
    await client.query("insert into orders(id,customer_id,product_total_kobo) values($1,$2,$3)", [orderId, input.customerId, totalKobo.toString()]);
    await client.query(
      `insert into payment_attempts(id,order_id,amount_kobo,provider_reference,confirmed_at,status,provider,order_currency,
        provider_currency,provider_amount_unit,provider_amount,provider_amount_paid,provider_fee_amount,provider_fee_currency,
        provider_merchant_bears_cost,provider_fee_paid_by,provider_session_id)
       values($1,$2,$3,$4,$5,'succeeded','bachs','NGN','NGN','decimal_major',$6,$6,'0.00','NGN',true,'merchant',$7)`,
      [attemptId, orderId, totalKobo.toString(), chargeId, input.capturedAt, major(totalKobo), sessionId],
    );
    const reconciliation = {
      checkoutId: sessionId, chargeId, baseAmount: major(totalKobo), amountPaid: major(totalKobo),
      feeAmount: "0.00", feeCurrency: "NGN",
    };
    await client.query(
      `insert into payment_events(payment_attempt_id,event_type,next_status,details)
       values($1,'provider_reconciled_success','succeeded',$2::jsonb)`, [attemptId, JSON.stringify(reconciliation)],
    );
    if (input.duplicateReconciliation) {
      await client.query(
        `insert into payment_events(payment_attempt_id,event_type,next_status,details)
         values($1,'provider_reconciled_success','succeeded',$2::jsonb)`, [attemptId, JSON.stringify(reconciliation)],
      );
    }
    for (const item of input.items) {
      await client.query(
        `insert into order_items(id,order_id,product_id,variant_id,product_name_snapshot,sku_snapshot,size_snapshot,color_snapshot,line_total_kobo,quantity)
         values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [randomUUID(), orderId, item.productId, item.variantId, item.name, item.sku, item.size, item.color, item.lineTotalKobo.toString(), item.quantity],
      );
    }
    const refundKobo = input.fullRefund ? totalKobo : input.partialRefundKobo;
    if (refundKobo !== undefined) {
      const requestId = randomUUID();
      const refundAttemptId = randomUUID();
      const refundReference = `synthetic-refund-${randomUUID()}`;
      const providerRefundId = `synthetic-provider-refund-${randomUUID()}`;
      const requestedAmount = major(refundKobo);
      const refundedAmount = requestedAmount;
      await client.query("insert into refund_requests(id,payment_attempt_id,amount_kobo,status,currency) values($1,$2,$3,'succeeded','NGN')", [requestId, attemptId, refundKobo.toString()]);
      await client.query(
        `insert into refund_attempts(id,refund_request_id,provider,status,confirmed_at,provider_currency,provider_reference,
          provider_refund_id,provider_charge_id,provider_amount,refunded_amount)
         values($1,$2,'bachs','succeeded',$3,'NGN',$4,$5,$6,$7,$8)`,
        [refundAttemptId, requestId, input.capturedAt, refundReference, providerRefundId, chargeId, requestedAmount, refundedAmount],
      );
      const refundEvidence = {
        providerRefundId, chargeId, reference: refundReference, requestedAmount, refundedAmount, currency: "NGN",
      };
      await client.query(
        `insert into refund_events(refund_request_id,refund_attempt_id,event_type,status,details)
         values($1,$2,'provider.refund_succeeded','succeeded',$3::jsonb)`,
        [requestId, refundAttemptId, JSON.stringify(refundEvidence)],
      );
    }
    return orderId;
  };

  const item = (productId: string, variantId: string, name: string, sku: string, size: string, color: string, kobo: bigint, quantity: number): PurchaseItem => ({
    productId, variantId, name, sku, size, color, lineTotalKobo: kobo, quantity,
  });
  const a = ids.customerA; const b = ids.customerB; const c = ids.customerC; const d = ids.customerD;
  const historicalFullyRefundedA = await makePurchase({
    customerId: a, capturedAt: "2026-05-10T10:00:00.000Z", fullRefund: true,
    items: [item(ids.productA, ids.variantA, "A Original", "A-OLD", "S", "Red", 10000n, 1)],
  });
  const historicalFullyRefundedC = await makePurchase({
    customerId: c, capturedAt: "2026-05-20T10:00:00.000Z", fullRefund: true,
    items: [item(ids.productB, ids.variantB, "B Original", "B-OLD", "M", "Blue", 5000n, 1)],
  });
  const comparisonA = await makePurchase({
    customerId: a, capturedAt: "2026-06-05T10:00:00.000Z",
    items: [item(ids.productA, ids.variantA, "A June Snapshot", "A-JUNE", "M", "Red", 20000n, 2)],
  });
  const comparisonD = await makePurchase({
    customerId: d, capturedAt: "2026-06-20T10:00:00.000Z",
    items: [item(ids.productC, ids.variantC, "C June Snapshot", "C-JUNE", "L", "Green", 10000n, 1)],
  });
  const exactLargeKobo = 9007199254740993n;
  const currentA = await makePurchase({
    customerId: a, capturedAt: "2026-07-02T10:00:00.000Z", partialRefundKobo: 100n,
    items: [
      item(ids.productA, ids.variantA, "A Mid Snapshot", "A-MID", "L", "Blue", exactLargeKobo, 3),
      item(ids.productA, ids.variantA2, "A Second Variant", "A-V2", "S", "Green", 300n, 1),
    ],
  });
  const currentALabel = await makePurchase({
    customerId: a, capturedAt: "2026-07-03T10:00:00.000Z", duplicateReconciliation: true,
    items: [item(ids.productA, ids.variantA, "A Latest Snapshot", "A-LATEST", "XL", "Green", 700n, 1)],
  });
  const currentB = await makePurchase({
    customerId: b, capturedAt: "2026-07-03T11:00:00.000Z",
    items: [item(ids.productB, ids.variantB, "B July Snapshot", "B-JULY", "M", "Blue", 7000n, 2)],
  });
  const currentC = await makePurchase({
    customerId: c, capturedAt: "2026-07-04T10:00:00.000Z",
    items: [item(ids.productB, ids.variantB, "B July Newest", "B-NEWEST", "L", "Blue", 5000n, 1)],
  });
  const currentD = await makePurchase({
    customerId: d, capturedAt: "2026-07-05T10:00:00.000Z",
    items: [item(ids.productD, ids.variantD, "D Product", "D-SKU", "S", "Black", 900n, 2)],
  });
  const currentUnlinked = await makePurchase({
    customerId: null, capturedAt: "2026-07-06T10:00:00.000Z",
    items: [item(ids.productE, ids.variantE, "E Product", "E-SKU", "S", "Black", 1100n, 2)],
  });
  assert.ok([historicalFullyRefundedA, historicalFullyRefundedC, comparisonA, comparisonD, currentA, currentALabel, currentB, currentC, currentD, currentUnlinked].every(Boolean));

  const currentPeriod = {
    from: "2026-07-01T00:00:00.000Z", to: "2026-08-01T00:00:00.000Z",
    comparison: { from: "2026-06-01T00:00:00.000Z", to: "2026-07-01T00:00:00.000Z" },
  };
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const executor = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      return client.query(sql, values);
    },
  } as unknown as CustomerAnalyticsQueryable & ProductAnalyticsQueryable;
  const previousGate = process.env.CUSTOMERS_READS_ENABLED;
  try {
    process.env.CUSTOMERS_READS_ENABLED = "false";
    assert.deepEqual(await new CustomerAnalyticsService(undefined).getPeriodCustomers(currentPeriod, executor), {
      state: "unavailable", reason: "CUSTOMER_READS_DISABLED",
    }, "the existing customer read gate returns an explicit unavailable state");
    process.env.CUSTOMERS_READS_ENABLED = "true";
    const customers = await new CustomerAnalyticsService(undefined).getPeriodCustomers(currentPeriod, executor);
    assert.deepEqual(customers, {
      state: "available",
      current: { purchasingCustomers: 4, firstTimeCustomers: 1, returningCustomers: 3, unlinkedPaidOrders: 1 },
      previous: { purchasingCustomers: 2, firstTimeCustomers: 1, returningCustomers: 1, unlinkedPaidOrders: 0 },
    }, "fully refunded older purchases remain eligible historical customer purchases");

    const customerTrends = await new CustomerAnalyticsService(undefined).getCustomerTrends([
      { label: "June", from: "2026-06-01T00:00:00.000Z", to: "2026-07-01T00:00:00.000Z" },
      { label: "July", from: "2026-07-01T00:00:00.000Z", to: "2026-08-01T00:00:00.000Z" },
      { label: "August", from: "2026-08-01T00:00:00.000Z", to: "2026-09-01T00:00:00.000Z" },
    ], executor);
    assert.deepEqual(customerTrends, {
      state: "available",
      buckets: [
        { label: "June", from: "2026-06-01T00:00:00.000Z", to: "2026-07-01T00:00:00.000Z", purchasingCustomers: 2, firstTimeCustomers: 1, returningCustomers: 1, unlinkedPaidOrders: 0 },
        { label: "July", from: "2026-07-01T00:00:00.000Z", to: "2026-08-01T00:00:00.000Z", purchasingCustomers: 4, firstTimeCustomers: 1, returningCustomers: 3, unlinkedPaidOrders: 1 },
        { label: "August", from: "2026-08-01T00:00:00.000Z", to: "2026-09-01T00:00:00.000Z", purchasingCustomers: 0, firstTimeCustomers: 0, returningCustomers: 0, unlinkedPaidOrders: 0 },
      ],
    });
  } finally {
    if (previousGate === undefined) delete process.env.CUSTOMERS_READS_ENABLED;
    else process.env.CUSTOMERS_READS_ENABLED = previousGate;
  }

  const productAnalytics = new ProductAnalyticsService(undefined);
  const byRevenue = await productAnalytics.getTopProducts(currentPeriod, { sort: "revenue", limit: 10 }, executor);
  assert.deepEqual(byRevenue.data.map((row) => [row.productId, row.variantId]), [
    [ids.productA, ids.variantA], [ids.productB, ids.variantB], [ids.productE, ids.variantE], [ids.productD, ids.variantD], [ids.productA, ids.variantA2],
  ]);
  assert.equal(byRevenue.data[0]?.grossSalesKobo, (exactLargeKobo + 700n).toString(), "gross kobo is exact beyond Number.MAX_SAFE_INTEGER and ignores refund allocation");
  assert.equal(byRevenue.data[0]?.purchasedUnits, 4, "duplicate evidence and refund facts do not multiply item quantity");
  assert.deepEqual([byRevenue.data[0]?.productName, byRevenue.data[0]?.sku, byRevenue.data[0]?.variantName], ["A Latest Snapshot", "A-LATEST", "XL / Green"],
    "the most recent eligible snapshot supplies labels for stable historical identifiers");
  assert.deepEqual([byRevenue.data[1]?.grossSalesKobo, byRevenue.data[1]?.purchasedUnits, byRevenue.data[1]?.productName, byRevenue.data[1]?.sku],
    ["12000", 3, "B July Newest", "B-NEWEST"], "multiple orders aggregate once per item while current catalogue labels and prices are ignored");
  assert.deepEqual([byRevenue.data[4]?.grossSalesKobo, byRevenue.data[4]?.purchasedUnits], ["300", 1],
    "multiple item snapshots in one eligible order retain separate variant rankings");
  assert.deepEqual(byRevenue.data.slice(2, 4).map((row) => row.productId), [ids.productE, ids.productD], "revenue sort prioritizes gross sales when units tie");

  const byUnits = await productAnalytics.getTopProducts(currentPeriod, { sort: "units", limit: 10 }, executor);
  assert.deepEqual(byUnits.data.map((row) => [row.productId, row.purchasedUnits]), [
    [ids.productA, 4], [ids.productB, 3], [ids.productD, 2], [ids.productE, 2], [ids.productA, 1],
  ]);
  assert.deepEqual(byUnits.data.slice(2, 4).map((row) => [row.productId, row.grossSalesKobo]), [[ids.productD, "900"], [ids.productE, "1100"]],
    "units sort ignores conflicting revenue and applies stable product IDs after purchased units");
  const limited = await productAnalytics.getTopProducts(currentPeriod, { sort: "units", limit: 1 }, executor);
  assert.equal(limited.data.length, 1);
  assert.equal(limited.data[0]?.productId, ids.productA);

  const periodQuery = calls.find((call) => call.sql.includes("first_purchases"))!;
  const productQuery = calls.find((call) => call.sql.includes("eligible_items"))!;
  const periodPlan = await client.query<{ "QUERY PLAN": string }>(`explain (analyze,buffers,format text) ${periodQuery.sql}`, periodQuery.values);
  const productPlan = await client.query<{ "QUERY PLAN": string }>(`explain (analyze,buffers,format text) ${productQuery.sql}`, productQuery.values);
  assert.ok(periodPlan.rows.some((row) => row["QUERY PLAN"].includes("Execution Time")));
  assert.ok(productPlan.rows.some((row) => row["QUERY PLAN"].includes("Execution Time")));
  context.diagnostic(`Synthetic PostgreSQL plans\nCustomer cohort\n${summarizePlan(periodPlan.rows)}\nProduct ranking\n${summarizePlan(productPlan.rows)}`);
});

function summarizePlan(rows: readonly { "QUERY PLAN": string }[]): string {
  return rows.map((row) => row["QUERY PLAN"])
    .filter((line) => /(?:Seq Scan on|Index Scan using|CTE Scan on|Planning Time|Execution Time)/.test(line))
    .join("\n");
}
