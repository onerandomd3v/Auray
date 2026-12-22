# Architecture

## System overview

Auray is a pnpm TypeScript monorepo with three independently buildable and deployable applications. The storefront and Admin are separate Next.js applications; the NestJS API is the authority for commerce and owner operations. `packages/brand` contains shared visual assets and tokens. `packages/phone-number` provides shared country-aware phone parsing and E.164 normalization for checkout clients and the API; the API remains authoritative and derives no region from delivery addresses.

```text
apps/
  web/storefront/  Next.js public storefront
  web/admin/       Next.js single-owner dashboard and server-side BFF
  api/             NestJS modular-monolith REST API and webhooks
packages/brand/    Shared brand assets and tokens
packages/phone-number/ Shared country-aware phone normalization
packages/geography/ ISO country and subdivision reference data
packages/checkout-client-ip/ Request-bound checkout shopper-address proofs
infra/             Docker Compose, Caddy, admin proxy and backup tooling
docs/              Product, API, security, development and operations guidance
```

Public hostnames are deployment configuration: storefront, Admin, API and product media may use separate hosts. Cloudflare provides the configured DNS/proxy/WAF/TLS edge, Caddy routes application traffic on the client-provided VPS, and Docker Compose runs the services. PostgreSQL remains on a private network. These files describe the deployment design; they do not prove that client DNS, firewall, secrets, provider accounts or a live deployment have been verified.

## Application responsibilities

- **Storefront:** server-rendered public catalogue and policy reads, cart, guest checkout, payment initiation, private receipt and order status. It calls the API and does not access PostgreSQL or decide authoritative prices, stock or payment state. The NestJS API is its only runtime commerce data source; missing configuration or API errors remain explicit.
- **Admin:** owner catalogue, product media and variant stock, orders, a dedicated paid-order fulfilment queue, refunds, delivery observations, policy versions and business settings. The queue is a read-only projection of existing order/payment/fulfilment state; order detail remains the mutation surface. Browser requests go through fixed same-origin BFF routes. The BFF owns browser cookies and CSRF handling; NestJS independently authenticates and authorizes privileged operations. The authenticated API path is the only runtime data source; synthetic fixtures are isolated to automated tests.
- **NestJS API:** public commerce routes, admin authentication and owner routes, validation, pricing, reservations, checkout and payment reconciliation, policy acceptance/versioning, fulfilment, audit records, notifications and provider adapters.
- **PostgreSQL and Drizzle:** durable business state, reviewed forward migrations, transaction boundaries, uniqueness/idempotency constraints, audit history, reservation accounting and transactional notification outbox. Integration tests use an isolated PostgreSQL database.
- **Internal customer records:** guest orders may be linked to stable internal customer profiles using the approved deterministic name/email/phone policy. Profiles are owner-only operational groupings; they do not add customer accounts or public history. See [customer management](../features/customer-management.md).

The passwordless customer authentication foundation, explicit order grants, guest-order claims, grant-scoped customer order reads and Storefront portal are implemented behind separate default-off gates. The Storefront provides `/orders` history and `/orders/[reference]` details using the fixed customer BFF routes. Verified checkout grants are created only for a newly created order whose immutable email snapshot exactly matches the active verified identity. Historical orders are never associated by email matching. The customer order API exposes read-only order/item facts and does not expose internal customer profiles or financial mutation routes. The Storefront renders immutable purchase snapshots and server-derived delivery estimates. It does not look up current catalogue data or display product imagery because the approved customer projection provides no separately verified image source. Refund projections remain unavailable until their provider-evidence and fee-enforcement requirements are met. All customer features remain disabled by default. See the [customer order portal contract](../features/customer-order-portal.md).

Guest order snapshots retain optional WhatsApp contact and a plain-text order note. These nullable fields preserve historical records and legacy API clients. They are returned only by authenticated owner order projections. Owner WhatsApp actions open a status-aware `wa.me` link for manual review and sending; no WhatsApp message is sent by the application.

Checkout uses the shared phone-number package to validate region-specific national numbers or international numbers and normalize WhatsApp contacts to E.164. National-format input requires an explicit phone region; delivery-address country is not used as a parsing hint. Region is request context only and is not persisted. This shared parser can be reused by later customer-contact work without moving commerce rules out of the API.

## Backend modules and providers

The API is a modular monolith organized around catalogue, inventory, commerce, policy, admin authentication, business settings, notifications, database and provider modules. External SDK details stay behind narrow interfaces:

- **Bachs** handles product-payment checkout, signed webhook intake, provider inquiry/reconciliation and owner-authorized eligible NGN card refunds. New card refund intents carry organization-borne fee terms and only exact, authoritative zero-additional-fee provider evidence confirms success. A browser return or webhook alone does not prove payment or refund.
- **SendByte** delivers transactional email from a PostgreSQL outbox using stable idempotency identities, retries and signed delivery webhooks. Dispatch is a scheduled one-shot process, not an API background worker.
- **Cloudflare R2** stores product media through the object-storage adapter; browser clients never receive storage credentials.

Adapters provide provider boundaries; PostgreSQL, Drizzle, NestJS and Next.js are not abstracted for portability. Account and deployment verification requirements are described in the [provider adapter guide](../integrations/provider-adapters.md) and [operations guide](../operations/deployment-and-recovery.md).

## Commerce invariants

Payment, order, inventory reservation and fulfilment are separate state machines. The API calculates and verifies product prices. Stock reservations and payment transitions are transactional and idempotent; ambiguous, late or mismatched provider outcomes retain stock for reconciliation or enter review. A successful Bachs result must match the stored attempt, order reference, amount and currency before an order is marked paid. Delivery is quoted and paid outside the website; delivery observations never prove product payment. The active immutable policy is displayed at checkout, and the exact accepted version and timestamp are saved with each order. See the [product requirements](../features/product-requirements.md), [guest-order lifecycle](../features/guest-order-lifecycle.md), and [policy versioning](../features/policy-versioning.md).

## Admin security boundary

The browser talks only to the Admin BFF. The BFF stores opaque API sessions in host-only HttpOnly cookies, checks Origin and CSRF on mutations, and calls fixed API routes with server-only credentials. The API enforces owner authorization again. In production, the configured Caddy/admin-proxy path signs trusted client identity; PostgreSQL and the API remain private. Deployment verification of the external network path and secrets remains a release requirement; see [security](../security/security-boundaries.md), [admin authentication](../security/admin-authentication.md), and [operations](../operations/deployment-and-recovery.md).

The owner Business Overview Dashboard is implemented at `/` and uses the existing Admin BFF and NestJS owner authorization boundary. It is one dashboard, not a separate `/analytics` UI page; `/api/admin/analytics/*` are authenticated data endpoints for its sections. [Admin analytics contract](../features/admin-analytics.md) documents the implemented metric rules, periods, endpoint contracts, customer gate behavior, privacy limits and integration boundaries. `AnalyticsModule` is part of the existing modular monolith. No separate service or direct database access from Admin is introduced. Deployment and owner acceptance remain separate release evidence.

The optional MCP module uses the API's authorization and owner-management boundaries for scoped business reads and durable write actions. External writes default off; refund initiation, CIMD, and dynamic client registration are unavailable. See [MCP architecture](../integrations/mcp-architecture.md), [capability inventory](../integrations/mcp-tool-inventory.md), and [security design](../security/mcp-security.md) for capability and deployment constraints.

## Verification boundary

The repository contains catalogue, authentication, checkout, inventory, payments, refunds, policy, notifications, settings and fulfilment paths, with unit, HTTP, PostgreSQL integration and UI tests. Those tests provide code-level evidence, not proof of production DNS, firewall, provider configuration, live email, real R2 delivery, owner acceptance or backup recovery on the client environment. See [operations](../operations/deployment-and-recovery.md), [provider adapters](../integrations/provider-adapters.md), and [testing](../testing/testing-and-verification.md) for external verification requirements.
