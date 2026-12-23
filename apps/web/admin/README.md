# Auray Admin

Independent Next.js owner dashboard (port 3001), backed by the NestJS owner API through a same-origin server-side BFF.

## Routes

- `/` — Business Overview Dashboard with current commerce, financial, product and inventory summaries.
- `/products` — product list with search, category and status filters, cursor pagination, and supported status actions.
- `/products/new` — create a draft product.
- `/products/[id]` — edit product details and configure variants.
- `/categories` — search and filter primary categories, including their direct subcategory counts.
- `/categories/[id]` — manage a primary category's subcategories, including product counts, sort order, availability and actions.
- `/orders` — search, filter and paginate order snapshots, then review order details.
- `/orders/[reference]` — read an individual order and its authoritative payment and fulfilment states.
- `/refunds` — review eligible product payment attempts and request owner-authorized refunds.
- `/policies` — edit each of the five revisioned policy documents, preview the complete bundle safely, review active and historical versions (including legacy single-document history), and explicitly confirm publication.
- `/settings` — manage customer-facing business details and separate Admin login email/password security actions.
- `/forgot-password`, `/reset-password`, `/verify-email` — owner account recovery and new login-email verification pages.

## Catalogue integration boundary

The backend routes are under `/v1/admin/catalog`: categories (`GET/POST/PUT/DELETE`, plus `GET categories/:id/subcategories`), products (`GET/POST/PUT` and `PATCH products/:id/status`), and product variants (`GET/POST/PUT`). Responses wrap records in `data`; product pages include `meta.nextCursor`. Variant `priceKobo` is an integer number in requests and a decimal string in responses.

The authenticated, fixed-route Next.js BFF uses the API owner session and catalogue contracts. Browser code only calls same-origin `/api/admin/**` routes; API origins, the BFF transport key and client-identity HMAC key stay server-side. Sessions, MFA challenges and recovery grants use Secure, HttpOnly, host-only cookies. Mutations require the browser's exact Origin and the CSRF token from the readable host-only CSRF cookie in `X-CSRF-Token`. Every runtime uses the authenticated BFF and fails closed when configuration or an API integration is unavailable. Test-only fixtures are isolated under `test/support` and are never selectable by runtime configuration.

Configure the server-only variables listed in `.env.example` through the deployment's secret manager. The default production path requires `ADMIN_API_PRIVATE_NETWORK_VERIFIED=true` after the private API route is reviewed. Cross-provider staging may instead set `ADMIN_API_HTTPS_TRANSPORT_VERIFIED=true` only after reviewing the exact HTTPS API origin and confirming the API BFF key is configured; the API still validates that key, and NestJS still authorizes the owner session, CSRF and each operation. Do not claim a public Railway route is private.

Production sign-in defaults to Caddy overwriting `x-auray-client-address` with its Cloudflare-verified `{client_ip}` and routing through the isolated `admin-proxy` signer. Compose pins Caddy to a fixed address on an internal network, and the signer checks the TCP peer matches that address before trusting the header. It forwards only its documented browser-header allowlist, fixes `Host`, `X-Forwarded-Host` and `X-Forwarded-Proto` from the configured admin origin, and replaces the client address signature with base64url HMAC-SHA256 of `auray-admin-proxy-address-v1\0<canonical-address>` using the shared server-only `ADMIN_TRUSTED_PROXY_HMAC_KEY`. The BFF independently verifies the signature before deriving the separate rate-limit client ID; unsigned or mismatched requests fail closed. Never trust browser-supplied forwarding headers.

For a Vercel-hosted Admin, `ADMIN_TRUSTED_CLIENT_ADDRESS_SOURCE=vercel` opts into the Vercel ingress adapter. It accepts only the platform-provided single IP in `x-vercel-forwarded-for`, requires Vercel's `VERCEL=1` runtime marker, and creates the same HMAC identity before pseudonymization. Use this only when requests enter Vercel directly; a proxy in front of Vercel changes the trusted ingress assumptions. Keep the signed-proxy mode for Caddy deployments. The deployed request-header behavior and API route must be verified before enabling owner sign-in.

Product media uses the authenticated same-origin BFF and owner-authorized API routes. The API validates decoded JPEG, PNG and WebP content, stores originals through the provider-agnostic storage contract, and returns only configured public media URLs. Variant stock reads and writes use the verified variant contract, with stock-only payloads and authoritative `onHand`; inventory reservations remain owned by the API. Category deletion is allowed only when the category has no subcategories and no products assigned; deleting a category never deletes products.

The policy UI uses expected draft revisions, expected active-version IDs, explicit publication confirmation, immutable history and 50-version cursor pages. It uses the authenticated fixed-route BFF. The preview renders only a small Markdown subset as React text and elements; supplied HTML is never executed.

Order lists and details use the authenticated same-origin BFF routes `/api/admin/orders` and `/api/admin/orders/[reference]`, backed by the NestJS owner API. Guest contact correction is unavailable because no authorized mutation contract is exposed. Business settings use `/api/admin/settings/business`, described in [`docs/api/business-settings-api.md`](../../../docs/api/business-settings-api.md). Fulfilment and delivery quote/payment observations use `/api/admin/orders/[reference]/{fulfilment,delivery-quotes,delivery-payment-events}`. Payment entries are manual observations for off-site delivery payments and do not verify gateway transactions; historical quote payment records remain attached to the original quote, with no correction or replay UI. Production deployment and owner UAT require separate verification.

The Business Overview metric definitions, reporting periods, endpoint contracts and integration boundaries are in [`docs/features/admin-analytics.md`](../../../docs/features/admin-analytics.md). The `/api/admin/analytics/*` paths are authenticated data endpoints for dashboard sections, not separate browser pages.

Refund screens use the secured owner API and BFF routes. Dated Bachs sandbox evidence exists for simulated refund behavior; production merchant permissions and refund reconciliation remain separate verification requirements. The Playwright suite intercepts same-origin admin routes with deterministic synthetic responses; it does not verify production API access, PostgreSQL behavior, deployment, or owner acceptance.

## Design references

`BRAND.md`, `DESIGN.md`, and `@auray/brand` are the approved sources for the palette, typography, logo assets, tokens and interaction patterns. The admin imports the shared token CSS from its `globals.css` and uses the package wordmark and self-hosted Aileron and Poiret One fonts. Product images and variant stock use the authenticated API and show saved data; API inventory reservations remain authoritative. The product list does not invent aggregate stock values.

All privileged live writes must remain behind server-side owner authorization and NestJS validation. See `AGENTS.md` and the repository security requirements.

## Verification

Use Node 24 and pnpm 10.20.0. Run `pnpm --filter @auray/admin lint`, `typecheck`, `test`, `test:e2e`, and `build`. Admin lint, typecheck, unit and interaction tests, the proxy trust-boundary HTTP integration test, and the production build run automatically in GitHub Actions. CI also runs the focused Node HTTP test against the production Caddy configuration, signer and actual BFF routes; this does not require Playwright or a browser installation.

Unit and interaction tests live in domain directories under `test/`, with shared setup and mocks in `test/support/`. The test command discovers nested TypeScript and TSX test files and runs them serially. The focused proxy test lives at `test/auth/admin-proxy-trust-e2e.test.tsx`. See the [testing guide](../../../docs/testing/testing-and-verification.md#test-directory-organization).

`pnpm --filter @auray/admin test:e2e` remains available for local QA and explicit browser verification. It starts the local development server and uses Playwright Chromium; install the browser with `pnpm --filter @auray/admin exec playwright install chromium` when needed. Browser E2E does not run automatically on each push or pull request. Passing CI demonstrates the automated checks only; it is not owner UAT, deployment verification or production acceptance. Fixtures are disposable and do not represent persistent owner data.
