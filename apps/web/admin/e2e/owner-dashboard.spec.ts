import { expect, test, type Page, type Route } from "@playwright/test";

const orderReference = "ARY-2026-00481";
const syntheticOrder = {
  orderReference,
  createdAt: "2026-11-19T09:00:00.000Z",
  orderStatus: "confirmed",
  productPaymentStatus: "paid",
  fulfilmentStatus: "unfulfilled",
  deliveryPaymentStatus: "not_quoted",
  items: [{ productName: "Sample Linen Set", sku: "LINEN-SAMPLE-M", size: "M", color: "Ivory", quantity: 1, unitPriceKobo: 2500000, lineTotalKobo: 2500000 }],
  productTotalKobo: 2500000,
  customer: { name: "Ada Sample", email: "ada@example.test", phone: "+2348012345001" },
  deliveryAddress: { line1: "1 Sample Road", line2: null, city: "Lagos", state: "Lagos", postalCode: null, country: "NG" },
  acceptedPolicyVersionId: "policy-sample-v2",
  history: [{ id: "order-created", at: "2026-11-19T09:00:00.000Z", kind: "order_created", summary: "Order created" }],
} as const;

type QuoteStatus = "quoted" | "accepted" | "declined" | "superseded";
type DeliveryStatus = "unpaid" | "paid" | "waived" | "refunded";
type SyntheticQuote = { id: string; amountKobo: string; currency: "NGN"; status: QuoteStatus; notes: string | null; quotedAt: string; acceptedAt: string | null };
type SyntheticPayment = { id: string; status: DeliveryStatus; quoteId: string | null; notes: string | null; recordedAt: string };
type SyntheticAudit = { id: string; action: string; details: Record<string, unknown>; occurredAt: string };

function fulfilmentFixture(options: { verified?: boolean; delayPaymentMs?: number } = {}) {
  const verified = options.verified ?? true;
  const state = {
    order: { ...syntheticOrder, orderStatus: verified ? "confirmed" : "pending", productPaymentStatus: verified ? "paid" : "pending" },
    fulfilmentStatus: "unfulfilled" as "unfulfilled" | "processing" | "dispatched" | "delivered" | "returned",
    version: "2026-11-19T10:00:00.000Z",
    quotes: [] as SyntheticQuote[],
    payments: [] as SyntheticPayment[],
    history: [] as SyntheticAudit[],
    detailReads: 0,
    fulfilmentReads: 0,
    quoteReads: 0,
    historyReads: 0,
    fulfilmentWrites: 0,
    quoteWrites: 0,
    paymentWrites: 0,
    sequence: 0,
  };

  function activeQuote() {
    return [...state.quotes].filter((quote) => quote.status === "quoted" || quote.status === "accepted")
      .sort((left, right) => right.quotedAt.localeCompare(left.quotedAt) || right.id.localeCompare(left.id))[0] ?? null;
  }
  function currentPayment() {
    const current = activeQuote();
    return state.payments.find((event) => event.quoteId === current?.id) ?? (!state.quotes.length ? state.payments.find((event) => event.quoteId === null) : null) ?? null;
  }
  function currentDeliveryStatus() { return currentPayment()?.status ?? (activeQuote() ? "unpaid" : "not_quoted"); }
  function fulfillment() {
    const payment = currentPayment();
    return {
      orderReference,
      orderStatus: verified ? "paid" : "pending_payment",
      fulfilmentStatus: state.fulfilmentStatus,
      productPaymentStatus: verified ? "succeeded" : "created",
      productTotal: { amountKobo: 2500000, currency: "NGN" },
      version: state.version,
      latestDeliveryQuote: state.quotes[0] ?? null,
      latestDeliveryPayment: payment,
    };
  }
  function pushAudit(action: string, details: Record<string, unknown>) {
    state.sequence += 1;
    state.history.unshift({ id: `audit-${state.sequence}`, action, details, occurredAt: `2026-11-19T10:${String(state.sequence).padStart(2, "0")}:00.000Z` });
  }
  function addQuote(amountKobo: number, notes: string | null = null) {
    state.quotes.forEach((quote) => {
      if (quote.status === "quoted") {
        quote.status = "superseded";
        pushAudit("delivery_quote.status_changed", { previousStatus: "quoted", newStatus: "superseded" });
      }
    });
    state.sequence += 1;
    const id = `00000000-0000-4000-8000-${String(state.sequence).padStart(12, "0")}`;
    const quote: SyntheticQuote = { id, amountKobo: String(amountKobo), currency: "NGN", status: "quoted", notes, quotedAt: `2026-11-19T11:${String(state.sequence).padStart(2, "0")}:00.000Z`, acceptedAt: null };
    state.quotes.unshift(quote);
    pushAudit("delivery_quote.created", { amountKobo, currency: "NGN", status: "quoted" });
    return quote;
  }
  function failure(status: number, code: string) { return { status, json: { error: { code } } }; }

  async function handle(route: Route) {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const method = request.method();
    if (pathname === "/api/admin/orders" && method === "GET") {
      return route.fulfill({ json: { data: { data: [{ ...state.order, fulfilmentStatus: state.fulfilmentStatus, deliveryPaymentStatus: currentDeliveryStatus() }], total: 1 } } });
    }
    if (pathname === `/api/admin/orders/${orderReference}` && method === "GET") {
      state.detailReads += 1;
      return route.fulfill({ json: { data: { ...state.order, fulfilmentStatus: state.fulfilmentStatus, deliveryPaymentStatus: currentDeliveryStatus() } } });
    }
    if (pathname === `/api/admin/orders/${orderReference}/fulfilment` && method === "GET") {
      state.fulfilmentReads += 1;
      return route.fulfill({ json: { data: fulfillment() } });
    }
    if (pathname === `/api/admin/orders/${orderReference}/delivery-quotes` && method === "GET") {
      state.quoteReads += 1;
      return route.fulfill({ json: { data: state.quotes } });
    }
    if (pathname === `/api/admin/orders/${orderReference}/fulfilment/history` && method === "GET") {
      state.historyReads += 1;
      return route.fulfill({ json: { data: state.history } });
    }
    if (pathname === `/api/admin/orders/${orderReference}/fulfilment` && method === "PATCH") {
      state.fulfilmentWrites += 1;
      if (!verified) return route.fulfill({ ...failure(409, "ORDER_PAYMENT_NOT_VERIFIED") });
      const body = request.postDataJSON() as { status: typeof state.fulfilmentStatus };
      state.fulfilmentStatus = body.status;
      state.version = `2026-11-19T10:${String(10 + state.fulfilmentWrites).padStart(2, "0")}:00.000Z`;
      pushAudit(`order.fulfilment.${body.status}`, { previousStatus: "unfulfilled", newStatus: body.status });
      return route.fulfill({ json: { data: { ...fulfillment(), unchanged: false } } });
    }
    if (pathname === `/api/admin/orders/${orderReference}/delivery-quotes` && method === "POST") {
      state.quoteWrites += 1;
      const body = request.postDataJSON() as { amountKobo: number; notes?: string | null };
      const quote = addQuote(body.amountKobo, body.notes ?? null);
      return route.fulfill({ json: { data: quote } });
    }
    if (pathname.includes("/delivery-quotes/") && pathname.endsWith("/status") && method === "PUT") {
      const quoteId = pathname.split("/").at(-2)!;
      const quote = state.quotes.find((entry) => entry.id === quoteId);
      if (!quote || quote.status !== "quoted") return route.fulfill({ ...failure(409, "DELIVERY_QUOTE_TRANSITION_INVALID") });
      const body = request.postDataJSON() as { status: Exclude<QuoteStatus, "quoted"> };
      if (body.status === "accepted") state.quotes.filter((entry) => entry.status === "accepted").forEach((entry) => {
        entry.status = "superseded";
        pushAudit("delivery_quote.status_changed", { previousStatus: "accepted", newStatus: "superseded" });
      });
      quote.status = body.status;
      if (body.status === "accepted") quote.acceptedAt = "2026-11-19T11:30:00.000Z";
      pushAudit("delivery_quote.status_changed", { previousStatus: "quoted", newStatus: body.status });
      return route.fulfill({ json: { data: quote } });
    }
    if (pathname === `/api/admin/orders/${orderReference}/delivery-payment-events` && method === "POST") {
      state.paymentWrites += 1;
      if (options.delayPaymentMs) await new Promise((resolve) => setTimeout(resolve, options.delayPaymentMs));
      const body = request.postDataJSON() as { quoteId?: string | null; status: DeliveryStatus; notes?: string | null };
      const quoteId = body.quoteId?.toLowerCase() ?? null;
      if (quoteId && (!state.quotes.some((quote) => quote.id === quoteId) || activeQuote()?.id !== quoteId))
        return route.fulfill({ ...failure(409, "DELIVERY_PAYMENT_QUOTE_NOT_CURRENT") });
      if (!quoteId && state.quotes.length) return route.fulfill({ ...failure(409, "DELIVERY_PAYMENT_QUOTE_REQUIRED") });
      if (["paid", "refunded"].includes(body.status) && state.quotes.find((quote) => quote.id === quoteId)?.status !== "accepted")
        return route.fulfill({ ...failure(409, "DELIVERY_QUOTE_NOT_ACCEPTED") });
      const previous = state.payments.find((event) => event.quoteId === quoteId);
      if (previous?.status === body.status) return route.fulfill({ json: { data: { ...previous, unchanged: true } } });
      const valid = previous?.status === "unpaid" ? ["paid", "waived"].includes(body.status)
        : previous?.status === "paid" ? body.status === "refunded"
          : !previous && ["unpaid", "paid", "waived"].includes(body.status);
      if (!valid) return route.fulfill({ ...failure(409, "DELIVERY_PAYMENT_TRANSITION_INVALID") });
      state.sequence += 1;
      const event: SyntheticPayment = { id: `payment-${state.sequence}`, status: body.status, quoteId, notes: body.notes ?? null, recordedAt: "2026-11-19T11:45:00.000Z" };
      state.payments.unshift(event);
      pushAudit("delivery_payment.recorded", { quoteId, newStatus: body.status });
      return route.fulfill({ json: { data: { ...event, unchanged: false } } });
    }
    return route.fulfill({ status: 404, json: { error: { code: "E2E_FIXTURE_ROUTE_NOT_FOUND", path: pathname, method } } });
  }

  return { state, addQuote, handle, activeQuote };
}

async function installFulfilmentFixture(page: Page, options?: { verified?: boolean; delayPaymentMs?: number }) {
  const fixture = fulfilmentFixture(options);
  await page.route("**/api/admin/orders**", async (route) => { await fixture.handle(route); });
  await page.route("**/api/admin/settings/business", (route) => route.fulfill({ json: { data: null } }));
  await page.context().addCookies([{ name: "__Host-auray-admin-csrf", value: "a".repeat(43), domain: "localhost", path: "/", secure: true, sameSite: "Strict" }]);
  return fixture;
}

test("owner sign-in exposes labeled credentials and a usable submit action", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/login");
  await expect(page.getByLabel("Email")).toBeVisible();
  await expect(page.getByLabel("Password")).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue" })).toBeEnabled();
});

test("owner routes render their page landmarks and remain usable at common widths", async ({ page }) => {
  await page.route("**/api/admin/settings/business", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: null }) });
  });

  for (const width of [375, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/settings");
    await expect(page.getByRole("heading", { name: "Business settings" })).toBeVisible();
    await expect(page.getByRole("form", { name: "Business settings" })).toBeVisible();

    const dimensions = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      content: document.documentElement.scrollWidth,
    }));
    expect(dimensions.content, `horizontal overflow at ${width}px`).toBeLessThanOrEqual(dimensions.viewport);
  }
});

test("mobile navigation supports keyboard focus, Escape, and focus restoration", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");

  const trigger = page.getByRole("button", { name: "Open navigation menu" });
  await trigger.click();
  const menu = page.getByRole("navigation", { name: "Main navigation" });
  const firstLink = menu.getByRole("link", { name: "Dashboard" });
  await expect(firstLink).toBeFocused();
  await firstLink.press("Escape");
  await expect(menu).toBeHidden();
  await expect(page.getByRole("button", { name: "Open navigation menu" })).toBeFocused();
});

test("owner can navigate between merged order and settings screens", async ({ page }) => {
  await installFulfilmentFixture(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/orders");
  await expect(page.getByRole("heading", { name: "Orders" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Orders" }))
    .toHaveAttribute("aria-current", "page");

  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Settings" }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole("heading", { name: "Business settings" })).toBeVisible();
});

test("owner records fulfilment, quote and manual delivery payment while keeping payment scopes separate", async ({ page }) => {
  const fixture = await installFulfilmentFixture(page, { delayPaymentMs: 120 });
  const requests: string[] = [];
  page.on("request", (request) => requests.push(new URL(request.url()).pathname));
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`/orders/${orderReference}`);

  const states = page.getByRole("region", { name: "Order states" });
  await expect(states.getByText("Confirmed")).toBeVisible();
  await expect(states.getByText("Paid", { exact: true })).toBeVisible();
  await expect(page.getByText("Latest recorded status: Not Quoted")).toBeVisible();
  await expect(page.getByRole("button", { name: "Mark processing" })).toBeEnabled();

  const processing = page.getByRole("button", { name: "Mark processing" });
  await processing.click();
  const transitionDialog = page.getByRole("dialog");
  await expect(transitionDialog).toHaveAttribute("aria-labelledby");
  await expect(transitionDialog).toContainText(`Order ${orderReference} will move to Processing`);
  await page.keyboard.press("Escape");
  await expect(transitionDialog).toBeHidden();
  await expect(processing).toBeFocused();

  await processing.click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirm" }).click();
  await expect(states.getByText("Processing")).toBeVisible();
  expect(fixture.state.fulfilmentWrites).toBe(1);
  expect(fixture.state.detailReads).toBeGreaterThanOrEqual(2);

  const quoteAmount = page.getByLabel("Amount (NGN)");
  await quoteAmount.fill("0");
  await page.getByRole("button", { name: "Create delivery quote" }).click();
  await expect(page.getByRole("region", { name: "Fulfilment and delivery" }).getByRole("alert")).toContainText("positive delivery amount");
  expect(fixture.state.quoteWrites).toBe(0);

  await quoteAmount.fill("1250.50");
  await page.getByRole("button", { name: "Create delivery quote" }).click();
  await expect(page.getByRole("dialog")).toContainText("₦1,250.50 will be saved with status Quoted as an NGN delivery quote");
  await page.getByRole("dialog").getByRole("button", { name: "Create quote" }).click();
  await expect(page.getByText("₦1,250.50")).toBeVisible();
  await expect(page.getByText("Delivery quote created")).toBeVisible();
  const declined = fixture.state.quotes[0]!;
  await page.getByRole("button", { name: "Decline" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirm" }).click();
  expect(declined.status).toBe("declined");
  await expect(page.getByText("Delivery quote status changed")).toBeVisible();

  await quoteAmount.fill("2000");
  await page.getByRole("button", { name: "Create delivery quote" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Create quote" }).click();
  const accepted = fixture.state.quotes[0]!;
  expect(accepted.id).not.toBe(declined.id);
  await page.getByRole("button", { name: "Accept" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirm" }).click();
  expect(accepted.status).toBe("accepted");
  await expect(page.getByText("· Accepted", { exact: true })).toBeVisible();

  await page.getByLabel("Record status").selectOption("paid");
  await page.getByRole("button", { name: "Record delivery status" }).click();
  const paymentDialog = page.getByRole("dialog");
  await expect(paymentDialog).toContainText("manual Paid observation");
  await paymentDialog.getByRole("button", { name: "Record status" }).dblclick();
  await expect(page.getByText("Latest recorded status: Paid")).toBeVisible();
  await expect(page.getByText("Delivery payment recorded · Paid")).toBeVisible();
  expect(fixture.state.paymentWrites).toBe(1);
  expect(fixture.state.payments).toHaveLength(1);

  await quoteAmount.fill("3000");
  await page.getByRole("button", { name: "Create delivery quote" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Create quote" }).click();
  const replacement = fixture.state.quotes[0]!;
  expect(replacement.status).toBe("quoted");
  expect(fixture.state.payments[0]?.quoteId).toBe(accepted.id);
  await expect(page.getByText("Latest recorded status: Unpaid")).toBeVisible();
  await expect(states.getByText("Paid", { exact: true })).toBeVisible();

  const historicalReplay = await page.evaluate(async ({ quoteId, reference }) => {
    const response = await fetch(`/api/admin/orders/${reference}/delivery-payment-events`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ quoteId, status: "paid" }),
    });
    return { status: response.status, body: await response.json() };
  }, { quoteId: accepted.id, reference: orderReference });
  expect(historicalReplay.status).toBe(409);
  expect(historicalReplay.body).toMatchObject({ error: { code: "DELIVERY_PAYMENT_QUOTE_NOT_CURRENT" } });
  expect(fixture.state.paymentWrites).toBe(2);
  expect(fixture.state.payments).toHaveLength(1);
  expect(requests.some((path) => /payment-attempt|bachs|webhook/i.test(path))).toBe(false);
});

test("stale quote conflicts reload authoritative records and do not retry or show success", async ({ page }) => {
  const fixture = await installFulfilmentFixture(page);
  const oldAccepted = fixture.addQuote(250000);
  oldAccepted.status = "accepted";
  oldAccepted.acceptedAt = "2026-11-19T11:30:00.000Z";
  await page.goto(`/orders/${orderReference}`);
  await expect(page.getByLabel("Record status")).toBeVisible();
  const initialReads = { fulfilment: fixture.state.fulfilmentReads, quotes: fixture.state.quoteReads, history: fixture.state.historyReads };
  await page.getByLabel("Record status").selectOption("paid");
  await page.getByRole("button", { name: "Record delivery status" }).click();
  await expect(page.getByRole("dialog")).toContainText(oldAccepted.id);

  const currentReplacement = fixture.addQuote(300000);
  await page.getByRole("dialog").getByRole("button", { name: "Record status" }).click();
  await expect(page.getByText(/This quote is no longer current/i)).toBeVisible();
  await expect(page.getByText("Latest recorded status: Unpaid")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("The owner record was updated.")).toHaveCount(0);
  expect(fixture.state.paymentWrites).toBe(1);
  expect(fixture.state.payments).toHaveLength(0);
  expect(fixture.state.fulfilmentReads).toBe(initialReads.fulfilment + 1);
  expect(fixture.state.quoteReads).toBe(initialReads.quotes + 1);
  expect(fixture.state.historyReads).toBe(initialReads.history + 1);
  expect(fixture.activeQuote()?.id).toBe(currentReplacement.id);
});

test("unverified product payment blocks fulfilment and delivery writes", async ({ page }) => {
  const fixture = await installFulfilmentFixture(page, { verified: false });
  await page.goto(`/orders/${orderReference}`);
  await expect(page.getByText("Product payment is not verified")).toBeVisible();
  await expect(page.getByRole("button", { name: "Mark processing" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Create delivery quote" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Record delivery status" })).toBeDisabled();
  expect(fixture.state.fulfilmentWrites + fixture.state.quoteWrites + fixture.state.paymentWrites).toBe(0);
});

test("fulfilment confirmation remains accessible and fits phone, tablet and desktop widths", async ({ page }) => {
  await installFulfilmentFixture(page);
  for (const width of [375, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/orders/${orderReference}`);
    const opener = page.getByRole("button", { name: "Mark processing" });
    await opener.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("will move to Processing");
    const geometry = await page.evaluate(() => {
      const element = document.querySelector("dialog[open]");
      return { viewport: document.documentElement.clientWidth, page: document.documentElement.scrollWidth, dialog: element?.getBoundingClientRect().width ?? 0 };
    });
    expect(geometry.page, `page overflow at ${width}px`).toBeLessThanOrEqual(geometry.viewport);
    expect(geometry.dialog, `confirmation overflow at ${width}px`).toBeLessThanOrEqual(width);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
  }
});
