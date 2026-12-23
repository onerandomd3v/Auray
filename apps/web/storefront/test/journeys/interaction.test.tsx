/**
 * Customer interactions in a browser-like DOM: choosing a size and adding to the bag, editing the bag
 * against server prices, the checkout form's validation and focus, and opening a private receipt link.
 */
import assert from "node:assert/strict";
import test, { before } from "node:test";
import { setupDom, settle, testing } from "../support/dom-setup";
import { createMockApi } from "../support/mock-api/api";

setupDom("http://localhost:3000/");

const fixtureApi = createMockApi({ resolveImage: (key) => `/test-media/${key}.webp`, randomToken: () => "r".repeat(64) });
before(() => {
  process.env.AURAY_API_URL = "http://api.example.test";
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/v1/, "");
    try {
      let result: unknown;
      if (path === "/catalog/categories" && init?.method !== "POST") result = await fixtureApi.listCategories();
      else if (path === "/catalog/products" && init?.method !== "POST") result = await fixtureApi.listProducts(Object.fromEntries(url.searchParams) as never);
      else if (path.startsWith("/catalog/products/")) result = await fixtureApi.getProduct(decodeURIComponent(path.slice("/catalog/products/".length)));
      else if (path === "/policies/current") result = await fixtureApi.getCurrentPolicy();
      else if (path === "/store-info") result = await fixtureApi.getStoreInfo();
      else if (path === "/checkouts/preview" && init?.method === "POST") result = await fixtureApi.previewCheckout(JSON.parse(String(init.body)).items);
      else if (path.startsWith("/guest/orders/")) {
        const reference = decodeURIComponent(path.slice("/guest/orders/".length));
        const token = new Headers(init?.headers).get("authorization")?.replace(/^Bearer /i, "") ?? "";
        result = await fixtureApi.getGuestOrder(reference, token);
      } else return Response.json({ title: "Fixture route unavailable", status: 404, code: "NOT_FOUND" }, { status: 404 });
      return Response.json(result && typeof result === "object" && "data" in result ? result : { data: result });
    } catch (error) {
      const status = typeof error === "object" && error !== null && "status" in error ? Number(error.status) : 500;
      const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "SERVICE_UNAVAILABLE";
      return Response.json({ title: error instanceof Error ? error.message : "Fixture request failed", status, code }, { status });
    }
  };
});

const loadComponents = async () => ({
  ...(await import("../../src/components/product/variant-picker")),
  ...(await import("../../src/components/cart/bag-view")),
  ...(await import("../../src/components/checkout/checkout-flow")),
  ...(await import("../../src/components/receipt/receipt-view")),
  ...(await import("../../src/lib/api")),
});

test("choosing a size enables Add to bag, confirms politely and stores only ids and quantity", async () => {
  const { VariantPicker, api } = await loadComponents();
  const product = (await api().getProduct("olive-agbada"))!;
  testing.render(<VariantPicker product={product} />);
  const button = testing.screen.getByRole("button", { name: "Select a size" }) as HTMLButtonElement;
  assert.equal(button.disabled, true);
  assert.equal((testing.screen.getByLabelText(/XL/) as HTMLInputElement).disabled, true, "sold-out size is disabled");

  testing.fireEvent.click(testing.screen.getByLabelText("L"));
  const add = testing.screen.getByRole("button", { name: "Add to bag" }) as HTMLButtonElement;
  assert.equal(add.disabled, false);
  testing.fireEvent.click(add);
  await settle();

  assert.match(testing.screen.getByRole("status").textContent ?? "", /Added to your bag/);
  assert.ok(testing.screen.getByRole("link", { name: "View bag" }));
  const stored = JSON.parse(window.localStorage.getItem("auray.bag.v1") ?? "[]");
  assert.deepEqual(Object.keys(stored[0]).sort(), ["productSlug", "quantity", "variantId"]);
  assert.equal(stored[0].quantity, 1);
});

test("the bag reprices from the server, blocks checkout for sold-out lines and lets them be removed", async () => {
  const { BagView, api } = await loadComponents();
  const agbada = (await api().getProduct("olive-agbada"))!;
  const blazer = (await api().getProduct("tailored-black-blazer"))!;
  const { updateBag } = await import("../../src/lib/cart/store");
  updateBag(() => [
    { variantId: agbada.variants[1].id, productSlug: agbada.slug, quantity: 1 },
    { variantId: blazer.variants[0].id, productSlug: blazer.slug, quantity: 1 },
  ]);
  testing.render(<BagView />);
  await testing.screen.findByRole("link", { name: "Olive Agbada" });
  await settle(50);

  assert.ok(testing.screen.getByText(/One piece is no longer available/));
  assert.equal((testing.screen.getByRole("button", { name: "Continue to checkout" }) as HTMLButtonElement).disabled, true);

  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Increase quantity of olive agbada" }));
  await settle(50);
  assert.ok(
    testing.screen.getByText((_, el) => el?.tagName === "P" && el.textContent === "₦120,000 each"),
    "unit price shown once quantity is above 1",
  );

  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Remove it" }));
  await settle(50);
  assert.equal(testing.screen.queryByRole("link", { name: "Tailored Black Blazer" }), null);
  assert.equal(testing.screen.getByRole("link", { name: /Continue to checkout/ }).getAttribute("href"), "/checkout");
  const total = testing.screen.getAllByText("Total to pay now").find((el) => el.tagName === "DT");
  assert.match(total?.parentElement?.textContent ?? "", /₦240,000/);
  // Phones also get a sticky bar with the same server total and a Checkout link.
  assert.equal(testing.screen.getByRole("link", { name: "Checkout" }).getAttribute("href"), "/checkout");
});

test("checkout: errors are summarised and focused, the review shows the details and the policy starts unchecked", async () => {
  const { CheckoutFlow, api } = await loadComponents();
  const agbada = (await api().getProduct("olive-agbada"))!;
  const { updateBag } = await import("../../src/lib/cart/store");
  updateBag(() => [{ variantId: agbada.variants[0].id, productSlug: agbada.slug, quantity: 1 }]);
  testing.render(<CheckoutFlow initialPolicy={await api().getCurrentPolicy()} />);
  await settle(50);

  testing.fireEvent.click(testing.screen.getByRole("button", { name: /Review your order/ }));
  await settle();
  const summary = testing.screen.getByRole("alert");
  assert.match(summary.textContent ?? "", /Please check these details/);
  assert.ok(testing.screen.getByRole("link", { name: /Phone number:/ }).getAttribute("href") === "#checkout-phone");
  assert.equal(testing.screen.queryByRole("link", { name: /WhatsApp number:/ }), null, "the summary never points at the hidden WhatsApp field when the checkbox is selected");
  assert.ok(summary.parentElement?.contains(document.activeElement), "focus moves to the error summary");
  assert.equal(testing.screen.getByLabelText(/Email/).getAttribute("aria-invalid"), "true");
  assert.equal(testing.screen.getByLabelText(/Phone number/).getAttribute("aria-invalid"), "true", "same-as-phone WhatsApp validation is announced on the visible phone field");

  const type = (label: RegExp, value: string) => testing.fireEvent.change(testing.screen.getByLabelText(label), { target: { value } });
  type(/Full name/, "Ada Obi");
  type(/^Email/, "ada@example.com");
  type(/Phone number/, "0803 123 4567");
  assert.equal(testing.screen.getByLabelText(/Phone number/).getAttribute("aria-invalid"), null, "editing the phone clears its stale shared-number error");
  const sameWhatsApp = testing.screen.getByRole("checkbox", { name: "Use my phone number for WhatsApp" }) as HTMLInputElement;
  assert.equal(sameWhatsApp.checked, true, "WhatsApp follows the phone by default");
  testing.fireEvent.change(document.getElementById("checkout-orderNote")!, { target: { value: "Please call first.\nLeave the parcel with reception." } });
  type(/Street address/, "12 Admiralty Way");
  type(/Town or city/, "Lekki");
  type(/State or region/, "Lagos");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: /Review your order/ }));
  await settle();

  assert.equal(document.activeElement?.textContent, "Review and pay", "focus moves to the step heading");
  assert.ok(testing.screen.getByText("ada@example.com"));
  assert.equal(testing.screen.queryByText(/WhatsApp:/), null, "a phone number is not presented as WhatsApp without explicit WhatsApp input");
  assert.ok(testing.screen.getByText((_, element) => element?.textContent === "Please call first.\nLeave the parcel with reception."), "the plain-text note remains multiline in review");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Edit details" }));
  await settle();
  assert.equal((testing.screen.getByRole("textbox", { name: /Order note/ }) as HTMLTextAreaElement).value, "Please call first.\nLeave the parcel with reception.", "review navigation preserves the note");
  testing.fireEvent.click(testing.screen.getByRole("checkbox", { name: "Use my phone number for WhatsApp" }));
  type(/WhatsApp number/, "+1 (202) 555-0100");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: /Review your order/ }));
  await settle();
  assert.ok(testing.screen.getByText("WhatsApp: +1 (202) 555-0100"), "an alternate WhatsApp number is retained on review");
  const box = testing.screen.getByRole("checkbox", { name: /I have read and accept the Legal and Policies collection/ }) as HTMLInputElement;
  assert.equal(box.checked, false, "acceptance is never pre-ticked");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: /Place order and pay/ }));
  await settle();
  assert.match(testing.screen.getByText(/Please read and accept the Legal and Policies collection to continue/).textContent ?? "", /accept/);
});

test("checkout error summary excludes cleared and undefined field errors", async () => {
  const { DetailsForm } = await import("../../src/components/checkout/details-form");
  const { EMPTY_DETAILS } = await import("../../src/lib/checkout/details");
  testing.render(<DetailsForm draft={EMPTY_DETAILS} errors={{ name: undefined, email: "  " }} showSummary onChange={() => {}} onSameWhatsappChange={() => {}} onPhoneRegionChange={() => {}} onSubmit={() => true} disabled={false} />);
  assert.equal(testing.screen.queryByRole("alert"), null);
});

test("checkout order-note errors are announced beside the textarea and the counter shows over-limit state", async () => {
  const { DetailsForm } = await import("../../src/components/checkout/details-form");
  const { EMPTY_DETAILS } = await import("../../src/lib/checkout/details");
  const orderNoteError = "Use 500 characters or fewer.";
  const draft = { ...EMPTY_DETAILS, orderNote: "😀".repeat(501) };
  testing.render(<DetailsForm draft={draft} errors={{ orderNote: orderNoteError }} showSummary onChange={() => {}} onSameWhatsappChange={() => {}} onPhoneRegionChange={() => {}} onSubmit={() => false} disabled={false} />);

  const textarea = testing.screen.getByRole("textbox", { name: /Order note/ }) as HTMLTextAreaElement;
  assert.equal(textarea.getAttribute("aria-invalid"), "true");
  assert.equal(textarea.getAttribute("aria-describedby"), "checkout-orderNote-error checkout-orderNote-count");
  assert.equal(document.getElementById("checkout-orderNote-error")?.textContent, orderNoteError);
  const counter = testing.screen.getByText("501/500 characters");
  assert.match(counter.className, /text-danger/);
});

test("checkout submission disables the WhatsApp checkbox and order note field", async () => {
  const { DetailsForm } = await import("../../src/components/checkout/details-form");
  const { EMPTY_DETAILS } = await import("../../src/lib/checkout/details");
  testing.render(<DetailsForm draft={EMPTY_DETAILS} errors={{}} showSummary={false} disabled onChange={() => {}} onSameWhatsappChange={() => {}} onPhoneRegionChange={() => {}} onSubmit={() => true} />);
  assert.equal((testing.screen.getByRole("checkbox", { name: "Use my phone number for WhatsApp" }) as HTMLInputElement).disabled, true);
  assert.equal((testing.screen.getByRole("textbox", { name: /Order note/ }) as HTMLTextAreaElement).disabled, true);
});

test("a private link opens the receipt, strips the token from the address bar and offers print and download", async () => {
  window.history.replaceState(null, "", "/receipt/AUR-MOCK-PAID#t=mock-guest-token-for-preset-orders");
  const { ReceiptView, api } = await loadComponents();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), window.location.origin);
    const reference = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
    const authorization = new Headers(init?.headers).get("authorization");
    const token = authorization?.match(/^Bearer ([^\s]+)$/i)?.[1] ?? null;
    const { loadGuestOrder } = await import("../../src/lib/receipt/access");
    const result = await loadGuestOrder(api(), reference, token);
    return Response.json(result);
  };

  try {
    testing.render(<ReceiptView reference="AUR-MOCK-PAID" store={null} />);
    assert.equal(window.location.hash, "", "token removed from the address bar on load");
    assert.ok(await testing.screen.findByRole("heading", { level: 1, name: "Order AUR-MOCK-PAID" }));
    assert.ok(testing.screen.getByText("Payment confirmed"));
    assert.ok(testing.screen.getByRole("button", { name: "Print" }));
    assert.ok(testing.screen.getByRole("button", { name: "Download" }));

    testing.cleanup();
    window.history.replaceState(null, "", "/receipt/AUR-MOCK-PAID#t=this-token-is-long-enough-but-wrong-000");
    testing.render(<ReceiptView reference="AUR-MOCK-PAID" store={null} />);
    assert.ok(await testing.screen.findByRole("heading", { level: 1, name: "This private link isn't working" }));
  } finally {
    testing.cleanup();
    globalThis.fetch = originalFetch;
  }
});
