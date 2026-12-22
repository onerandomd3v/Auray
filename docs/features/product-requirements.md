# Approved product requirements — Auray

**Status: approved product direction.** This is a non-commercial, code-facing summary of the signed Auray PRD and follow-up approved engineering decisions consolidated in the approved TDD dated 5 November 2026. This document is an implementation reference, not a replacement for the signed contract or an authorization to publish client-private documents.

## Customer journey
1. Customers browse physical fashion products by category, see product images and size/colour variants, and select variants with accurate per-variant in-stock/out-of-stock availability.
2. The cart and checkout use authoritative API prices and stock. Customers check out **as guests only** (no accounts or mandatory email/phone OTP).
3. Required checkout contact details: name, email, phone number, WhatsApp number and delivery address. The storefront defaults WhatsApp to the phone number with an option to enter a separate WhatsApp number. An optional plain-text order note is limited to 500 characters. Legacy API clients and historical orders may omit WhatsApp and notes. Provide an explicit review/confirmation of entered information.
4. Display the active published business policies and require an **unchecked-by-default**, affirmative acceptance before placing an order; record the accepted immutable policy version and timestamp.
5. **Only product value is paid on the website** via Bachs. Explain clearly before payment that delivery charges are excluded, quoted and collected separately by the owner **outside** the website.
6. On order creation/payment, provide a unique order reference and a secure read-only receipt/order summary that can be printed or downloaded. Do not treat a publicly known order ID as authorization.
7. Send transaction-related emails via SendByte for meaningful order/payment/delivery states. Email delivery failure cannot invalidate a valid order or verified payment.
8. Never subscribe a customer to marketing automatically on the basis of transaction or policy acceptance.

## Catalogue and stock
- Owner manages categories, products, images, size/colour variants and **inventory per variant** through a separate authenticated admin dashboard.
- Use clear out-of-stock labels. Prevent negative/oversold quantities using PostgreSQL transactional reservation logic and explicit invariants.
- Store immutable product/variant/price snapshots on historical order items even if catalogue data later changes.

## Money, payments, inventory and fulfilment
- Catalogue/accounting base currency is **NGN**; represent NGN order amounts as integer kobo. Keep any provider-side foreign-currency payment and settlement data exactly and separately; never round floating point currency conversions casually.
- International customers may be supported via **actual Bachs merchant capabilities**, which must be verified in sandbox/account configuration. Never advertise a payment method/currency that has not been verified.
- Customer product payment is initiated through Bachs' provider-specific adapter. Successful redirect/checkout-completion is **not proof of collected funds**. Mark paid only after an authoritative verified Bachs result matches the order reference and the exact expected provider-side amount and currency recorded for that payment attempt.
- For any enabled non-NGN checkout, persist the provider-side currency, exact amount representation in provider-defined units, and the applicable exchange quote/conversion basis **before payment initiation**, linked to the NGN order total and payment attempt. On confirmation, reconcile the authoritative provider amount/currency and reference against that stored tuple; preserve the mapping and quote basis in the audit ledger. Never compare a non-NGN provider payment amount directly to an NGN order total or infer a rate retroactively.
- Checkout/order/reservation/payment attempts are distinct records and state machines. Make provider webhook processing idempotent and auditable; handle retries, duplicate/out-of-order events, underpayments and disputes.
- A stock reservation cannot be released based solely on a guessed 15-minute timeout. Confirm checkout closure/expiry and no successful payment using Bachs. Late paid orders after released inventory require atomic reallocation or ON_HOLD/manual resolution; never oversell.
- Owner handles delivery, contacts buyers, arranges dispatch and **quotes and collects delivery fees entirely outside the website**. The admin may record delivery notes, quotes and a manual delivery-payment status, but never initiates or collects delivery payment. Product payment, manual delivery-payment records and fulfilment are distinct.
- Customers contact Auray through official support channels for return, exchange or refund requests; there is no customer-facing refund application or customer financial operation. The separately approved, read-only passwordless order portal exposes authorized order-specific refund status and provider-confirmed recipient amounts behind default-off feature gates under its [technical contract](customer-order-portal.md). Production activation remains subject to that contract's release gates. The owner reviews eligibility and initiates eligible NGN card product-payment refunds **from the Admin dashboard through NestJS and the Bachs payment adapter**. New eligible card refunds use organization-borne terms and do not deduct an additional refund processing fee from the customer's approved refund amount. A payment has at most one successful NGN card refund, whether partial or full. A refund request or provider acceptance is not completion. Retain original charge data and independently track pending, succeeded, failed and ambiguous provider refund states, amount/currency and audit events. The original payment processing fee remains a merchant expense. Before production release, verify merchant permissions and capability against the account. Existing simulated sandbox evidence does not establish production capability. Unsupported repayment methods remain manual support matters. The store’s voluntary-return policy does not override statutory consumer rights.

## Owner workflow
- Single-owner dashboard with secure login/session, explicit server-side authorization and audit logging.
- Owner creates/edits products, variants, stock and policies, views/orders and records fulfilment progress. Do not allow the UI to forge a paid state.
- The canonical owner-approved Business Policy copy is [`docs/features/business-policy.md`](business-policy.md). First database setup manually activates that pinned text as version 1 after migrations; an authenticated owner can also publish the first version from Admin if a database has no active policy. The owner can later edit a draft, preview the public page, and explicitly publish a new version. The storefront displays the **currently published immutable policy version**; the backend stores its exact text/version and acceptance timestamp against each order. Publishing another version affects future checkouts only; previously placed orders retain their accepted version. If a newer version publishes before an order is submitted, require review and acceptance of the newly active version before creating the order.

## Approved business policy

The customer-facing policy requires full payment for the products before order processing or dispatch. Delivery is offered within Nigeria and internationally; the fee and timing depend on location, and delivery is quoted and paid separately outside the website. Eligible returns or exchanges concern faulty or incorrect items; items must be unused, unworn, in original condition and retain their tags, and the customer should contact Auray within 48 hours of receipt. Order changes or cancellation requests must be made promptly and may be unavailable after processing begins. Customers should use the size guide, follow product-care instructions, and understand that photographed colour may vary by display and lighting. Official support channels handle questions and complaints. Statutory consumer rights remain protected. The canonical wording is [`docs/features/business-policy.md`](business-policy.md); the active published version in the database is what checkout and the public policy page display.

## Provider integration
- **Bachs**: narrow PaymentGateway interface for checkout, signed events, server reconciliation **and owner-authorized refunds**; authenticate and reconcile refund outcomes against the originating product payment with idempotency and exact amounts/currencies. Provider refund API support and merchant permissions must be verified before coding against them.
- **SendByte**: narrow EmailSender interface, official Node.js SDK, verified sender domain, PostgreSQL transactional outbox, stable idempotency keys, retries and signed delivery webhooks.
- **Cloudflare R2**: narrow ObjectStorage interface, controlled uploads and public product-media delivery; do not expose storage credentials to browsers.
- This is **provider portability**, not a mandate to abstract PostgreSQL, Drizzle, NestJS or Next.js.

## Operational and security acceptance
- Independent Next.js storefront and admin, NestJS REST API, PostgreSQL/Drizzle, Node 24, pnpm, Tailwind CSS 4, Docker Compose/Caddy on client-supplied VPS, Cloudflare proxy/WAF/TLS/origin controls.
- Secure private guest order links, host-only HttpOnly admin cookies, Argon2id, CSRF/origin checks, login/checkout rate limiting, redacted logs and no publicly exposed PostgreSQL.
- Reviewed migrations, independent CI, backup and tested recovery, integration tests covering concurrency, payment reconciliation, SendByte outbox and provider sandbox cases.

## Not in scope by default
Customer passwords, mandatory registration, customer financial operations, delivery payment in website checkout, automated logistics-provider integration, Redis/BullMQ, microservice split, and new external platform integrations without approval. Optional verified email identity for the read-only order portal is specified separately and never blocks guest checkout.

Provider account capabilities, production configuration and infrastructure evidence remain separate from these product requirements. See the [provider adapter guide](../integrations/provider-adapters.md), [operations guide](../operations/deployment-and-recovery.md), and [testing guide](../testing/testing-and-verification.md) for verification requirements. Do not infer production readiness from application code or automated tests.
