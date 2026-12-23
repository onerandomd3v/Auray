import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Alert } from "../../src/components/ui/alert";
import { StatusBadge } from "../../src/components/ui/badge";
import { Button } from "../../src/components/ui/button";
import { Checkbox } from "../../src/components/ui/checkbox";
import { TextField } from "../../src/components/ui/field";
import { OptionGroup } from "../../src/components/ui/option-group";
import { formatNaira, Price } from "../../src/components/ui/price";
import { statusMaps } from "../../src/components/ui/status";

test("loading button is disabled, busy and keeps its label", () => {
  const html = renderToStaticMarkup(<Button loading>Place order</Button>);
  assert.match(html, /disabled=""/);
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /Place order/);
  assert.match(html, /type="button"/);
});

test("text field links label, hint and error to the input", () => {
  const html = renderToStaticMarkup(<TextField id="email" label="Email" hint="For your receipt" error="Enter a valid email address." required />);
  assert.match(html, /<label for="email"/);
  assert.match(html, /aria-describedby="email-hint email-error"/);
  assert.match(html, /aria-invalid="true"/);
  assert.match(html, /required=""/);
  assert.match(html, /id="email-error"[^>]*>.*Enter a valid email address\./);
});

test("text field without error is not marked invalid", () => {
  const html = renderToStaticMarkup(<TextField id="name" label="Full name" />);
  assert.doesNotMatch(html, /aria-invalid="/);
  assert.doesNotMatch(html, /aria-describedby="/);
});

test("policy checkbox starts unchecked", () => {
  const html = renderToStaticMarkup(<Checkbox id="policy" name="policyAccepted" label="I accept the Legal and Policies collection" />);
  assert.match(html, /type="checkbox"/);
  assert.doesNotMatch(html, /checked=""/);
});

test("sold-out options are disabled and announced", () => {
  const html = renderToStaticMarkup(
    <OptionGroup
      name="size"
      legend="Size"
      options={[
        { value: "S", label: "S" },
        { value: "XL", label: "XL", disabled: true },
      ]}
    />,
  );
  assert.match(html, /<legend[^>]*>Size<\/legend>/);
  assert.match(html, /id="size-XL"[^>]*disabled=""/);
  assert.match(html, /, sold out/);
});

test("formatNaira formats integer kobo without floating point", () => {
  assert.equal(formatNaira(2500000), "₦25,000");
  assert.equal(formatNaira(2500050), "₦25,000.50");
  assert.equal(formatNaira(99), "₦0.99");
  assert.equal(formatNaira(0), "₦0");
  assert.equal(formatNaira(-150), "-₦1.50");
  assert.throws(() => formatNaira(10.5), TypeError);
  assert.match(renderToStaticMarkup(<Price amountKobo={2500000} />), /<data value="2500000"[^>]*>₦25,000<\/data>/);
});

test("status badges cover every contract status with a label", () => {
  const contract = {
    order: ["pending_payment", "paid", "on_hold", "cancelled", "completed"],
    payment: ["created", "pending", "succeeded", "failed", "cancelled", "disputed", "underpaid", "on_hold"],
    fulfilment: ["unfulfilled", "processing", "dispatched", "delivered", "returned"],
    deliveryPayment: ["unpaid", "paid", "waived", "refunded"],
    availability: ["in_stock", "out_of_stock"],
  } as const;
  for (const [kind, values] of Object.entries(contract)) {
    assert.deepEqual(Object.keys(statusMaps[kind as keyof typeof statusMaps]).sort(), [...values].sort(), kind);
  }
  assert.match(renderToStaticMarkup(<StatusBadge kind="payment" value="succeeded" />), /Payment confirmed/);
  assert.match(renderToStaticMarkup(<StatusBadge kind="payment" value="pending" />), /Payment processing/);
});

test("danger alerts interrupt, other alerts are polite", () => {
  assert.match(renderToStaticMarkup(<Alert tone="danger" title="Failed" />), /role="alert"/);
  assert.match(renderToStaticMarkup(<Alert tone="warning" title="Pending" />), /role="status"/);
});
