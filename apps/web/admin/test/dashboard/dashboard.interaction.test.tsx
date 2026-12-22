import assert from "node:assert/strict";
import { test, afterEach } from "node:test";
import { AdminHomePage } from "../../src/catalogue/admin-home";
import { customDays, naira } from "../../src/dashboard/analytics";
import { BareShell, testing } from "../support/interaction-test-setup";

const original = globalThis.fetch;
const calls: string[] = [];
afterEach(() => {
  globalThis.fetch = original;
  calls.length = 0;
});
const from = "2025-01-01T23:00:00Z",
  to = "2025-01-02T23:00:00Z";
const metric = (value: string | number | null) => ({
  value,
  previous: 0,
  changePercent: null,
  changeReason: value === null ? "no_eligible_orders" : "zero_baseline",
});
const overview = {
  asOf: to,
  period: { key: "last_30_days", from, to, complete: false },
  comparison: { from, to },
  metrics: {
    netProductRevenueKobo: metric("-9007199254740993123"),
    grossSalesKobo: metric("0"),
    confirmedRefundsKobo: metric("9007199254740993123"),
    paidOrders: metric(0),
    grossAverageOrderValueKobo: metric(null),
  },
  customers: { state: "unavailable", reason: "CUSTOMER_READS_DISABLED" },
  operations: {
    asOf: to,
    unfulfilled: 1,
    processing: 2,
    dispatched: 3,
    delivered: 4,
    returned: 5,
    cancelled: 6,
    pendingPayments: 7,
    failedPayments: 8,
    pendingRefunds: 9,
    paymentReviewOrders: 10,
  },
};
const variant = {
  productId: "dress",
  variantId: "rose",
  productName: "Silk dress",
  sku: "SD",
  size: "M",
  color: "Rose",
};
const fixtures: Record<string, unknown> = {
  overview,
  trends: { grain: "day", buckets: [{ from, to, netRevenueKobo: "-1", paidOrders: 0 }] },
  products: { data: [{ ...variant, variantName: "Rose M", grossSalesKobo: "123", purchasedUnits: 2 }] },
  inventory: {
    lowStockThreshold: 5,
    outOfStockCount: 1,
    lowStockCount: 0,
    alerts: [{ ...variant, available: 0, state: "out_of_stock" }],
  },
  "recent-orders": {
    data: [
      {
        orderReference: "AU-01",
        customerName: "Shopper",
        createdAt: from,
        productTotalKobo: "42",
        paymentStatus: "paid",
        fulfilmentStatus: "processing",
      },
    ],
  },
};
function render(respond?: (section: string, url: string) => Response | Promise<Response> | undefined) {
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    const section = url.split("?")[0]!.split("/").pop()!;
    return respond?.(section, url) ?? Response.json({ data: fixtures[section] });
  };
  testing.render(<AdminHomePage Shell={BareShell} />);
}
test("exact financial and gated states, signed chart table and workflow links", async () => {
  render();
  const s = testing.screen;
  await s.findAllByText("-₦90,071,992,547,409,931.23");
  const revenueTrigger = s.getByRole("button", { name: "View Net product revenue details" });
  testing.within(revenueTrigger).getByText("-₦90,071,992,547,409,931.23");
  s.getByText("Unavailable");
  s.getByText("No paid orders");
  assert.equal(s.queryByText("Compared with previous 30 days"), null);
  s.getByText("3 Jan 2025");
  assert.equal(s.queryByText("In progress"), null);
  s.getByText("Payment attention");
  s.getByText("Order outcomes");
  assert.ok(s.getAllByText("No change").length >= 1);
  assert.ok(s.queryAllByText(/end exclusive|observed through/).every((element) => element.closest("dialog") !== null));
  assert.equal(s.getAllByText("Zero baseline").length, 1);
  assert.equal(s.getAllByRole("img").length, 2);
  testing.fireEvent.click(revenueTrigger);
  const revenueDialog = s.getByRole("dialog", { name: "Net product revenue" });
  testing.within(revenueDialog).getByText(/Report in progress/);
  testing.within(revenueDialog).getByText(/Compared with/);
  assert.match(revenueDialog.textContent ?? "", /Compared with 2 Jan 2025, 00:00 – 3 Jan 2025, 00:00/);
  testing.fireEvent.click(s.getByRole("button", { name: "Close Net product revenue details" }));
  testing.fireEvent.click(s.getByRole("button", { name: /View exact figures/ }));
  const figures = s.getByRole("dialog", { name: "Sales trend figures" });
  assert.equal(figures.getAttribute("aria-modal"), "true");
  s.getByRole("columnheader", { name: "From" });
  s.getByRole("columnheader", { name: "Until (exclusive)" });
  s.getByRole("columnheader", { name: "Net product revenue" });
  s.getByRole("columnheader", { name: "Orders paid" });
  s.getByText("-₦0.01");
  assert.ok(s.getAllByText("₦0.00").length >= 1);
  testing.fireEvent.click(s.getByRole("button", { name: "Close sales trend figures" }));
  assert.equal(s.queryByRole("dialog", { name: "Sales trend figures" }), null);
  s.getByText("Out Of Stock");
  for (const orderLink of s.getAllByRole("link", { name: "AU-01" }))
    assert.equal(orderLink.getAttribute("href"), "/orders/AU-01");
  assert.equal(s.getByRole("link", { name: "Silk dress" }).getAttribute("href"), "/products/dress");
  assert.equal(s.getByRole("link", { name: "Fulfilment" }).getAttribute("href"), "/fulfilment");
  assert.ok(!document.body.textContent?.includes("0%"));
  assert.equal(naira("-9"), "-₦0.09");
});
test("period, grain and ranking requests stay scoped and ignore late success", async () => {
  let finish!: (response: Response) => void;
  render((section, url) =>
    section === "overview" && url.endsWith("last_30_days")
      ? new Promise<Response>((resolve) => {
          finish = resolve;
        })
      : undefined,
  );
  await testing.screen.findAllByText("Shopper");
  assert.equal(calls.length, 5);
  testing.screen.getByRole("button", { name: "Last 30 days", pressed: true });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Today" }));
  testing.screen.getByRole("button", { name: "Today", pressed: true });
  await testing.screen.findByText("Unavailable");
  testing.fireEvent.click(testing.screen.getByRole("combobox", { name: "Rank products by" }));
  testing.fireEvent.click(testing.screen.getByRole("option", { name: "Purchased units" }));
  const trendInterval = testing.screen.getByRole("combobox", { name: "Trend interval" });
  assert.match(trendInterval.className, /focus-visible:!outline-2/);
  assert.match(testing.screen.getByRole("combobox", { name: "Rank products by" }).className, /focus-visible:!outline-2/);
  testing.fireEvent.click(trendInterval);
  testing.fireEvent.click(testing.screen.getByRole("option", { name: "Weekly" }));
  assert.equal(document.activeElement, trendInterval, "changing interval keeps focus on the selector");
  await testing.act(async () =>
    finish(Response.json({ data: { ...overview, metrics: { ...overview.metrics, paidOrders: metric(9999) } } })),
  );
  assert.equal(testing.screen.queryByText("9,999"), null);
  assert.deepEqual(
    calls.slice(5).sort(),
    [
      "overview?period=today",
      "products?period=today&sort=revenue&limit=5",
      "products?period=today&sort=units&limit=5",
      "trends?period=today",
      "trends?period=today&grain=week",
    ].map((p) => "/api/admin/analytics/" + p),
  );
});
test("custom dates enforce inclusive bounds and reset incompatible grain", async (context) => {
  context.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15T12:00:00.000Z") });
  assert.equal(customDays("2024-01-01", "2024-12-31"), 366);
  for (const [a, b] of [
    ["2025-02-29", "2025-03-01"],
    ["2025-02-02", "2025-02-01"],
    ["2099-02-01", "2099-02-01"],
  ])
    assert.equal(customDays(a!, b!), null);
  const previous = globalThis.FormData;
  try {
    globalThis.FormData = window.FormData;
    render();
    await testing.screen.findAllByText("Shopper");
    testing.fireEvent.click(testing.screen.getByRole("combobox", { name: "Trend interval" }));
    testing.fireEvent.click(testing.screen.getByRole("option", { name: "Daily" }));
    assert.equal(testing.screen.queryByRole("button", { name: "Custom" }), null);
    testing.fireEvent.click(testing.screen.getByRole("button", { name: /Choose dates/ }));
    for (let i = 0; i < 35; i++)
      testing.fireEvent.click(testing.screen.getByRole("button", { name: "Previous month" }));
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "1 Jan 2024" }));
    for (let i = 0; i < 11; i++) testing.fireEvent.click(testing.screen.getByRole("button", { name: "Next month" }));
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "31 Dec 2024" }));
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Apply range" }));
    await testing.screen.findByText("Unavailable");
    assert.ok(calls.includes("/api/admin/analytics/trends?from=2024-01-01&to=2024-12-31"));
    testing.fireEvent.click(testing.screen.getByRole("combobox", { name: "Trend interval" }));
    assert.equal(testing.screen.queryByRole("option", { name: "Weekly" }), null);
  } finally {
    globalThis.FormData = previous;
  }
});
test("section retry is isolated and empty data is distinct from failure", async () => {
  let failed = false;
  render((section) => {
    if (section === "inventory" && !failed) {
      failed = true;
      return new Response(null, { status: 503 });
    }
    if (section === "overview")
      return Response.json({
        data: {
          ...overview,
          customers: {
            state: "available",
            purchasingCustomers: { ...metric(3), previous: 2, changePercent: 50, changeReason: null },
            firstTimeCustomers: metric(1),
            returningCustomers: metric(2),
            unlinkedPaidOrders: metric(0),
          },
        },
      });
    return Response.json({
      data: { data: [], buckets: [], alerts: [], lowStockThreshold: 5, outOfStockCount: 0, lowStockCount: 0 },
    });
  });
  await testing.screen.findByText("Could not load inventory");
  testing.screen.getByText("+50%");
  testing.screen.getByText("Returning");
  testing.screen.getByText("No orders yet.");
  testing.screen.getByText("No trend data in this period.");
  testing.screen.getByText("No paid products in this period.");
  testing.fireEvent.click(testing.screen.getByText("Retry"));
  await testing.screen.findByText("No current stock alerts.");
  assert.deepEqual(calls.slice(5), ["/api/admin/analytics/inventory?limit=5"]);
});

test("information tooltips close on scroll and resize", async () => {
  render();
  await testing.screen.findByText("Threshold 5");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "More about Low-stock threshold" }));
  testing.screen.getByRole("tooltip");
  testing.fireEvent.scroll(window);
  assert.equal(testing.screen.queryByRole("tooltip"), null);

  testing.fireEvent.click(testing.screen.getByRole("button", { name: "More about Low-stock threshold" }));
  testing.screen.getByRole("tooltip");
  testing.fireEvent.resize(window);
  assert.equal(testing.screen.queryByRole("tooltip"), null);
});
