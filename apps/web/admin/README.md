# Auray Admin

Independent Next.js owner dashboard (port 3001). COD-393 adds product and category management screens over the existing NestJS catalogue contract.

## Routes

- `/` — catalogue dashboard entry point.
- `/products` — product list with search, category and status filters, cursor pagination, and supported status actions.
- `/products/new` — create a draft product.
- `/products/[id]` — edit product details and configure variants.
- `/categories` — list, create and edit categories, including sort order and parent category.
- `/orders` — search, filter and paginate order snapshots, then review order details.
- `/orders/[reference]` — read an individual order and its authoritative payment and fulfilment states.
- `/refunds` — review eligible product payment attempts and request owner-authorized refunds.
- `/policies` — edit a revisioned business-policy draft, preview saved text safely, review active and historical published versions, and explicitly confirm publication.
- `/settings` — manage customer-facing business name and support contacts with optimistic concurrency.

## Catalogue integration boundary

The backend routes are under `/v1/admin/catalog`: categories (`GET/POST/PUT`), products (`GET/POST/PUT` and `PATCH products/:id/status`), and product variants (`GET/POST/PUT`). Responses wrap records in `data`; product pages include `meta.nextCursor`. Variant `priceKobo` is an integer number in requests and a decimal string in responses.

The authenticated, fixed-route Next.js BFF uses the COD-385 owner session and catalogue contracts. Browser code only calls same-origin `/api/admin/**` routes; API origins, the BFF transport key and client-identity HMAC key stay server-side. Sessions, MFA challenges and recovery grants use Secure, HttpOnly, host-only cookies. Mutations require the browser's exact Origin and the CSRF token from the readable host-only CSRF cookie in `X-CSRF-Token`. All environments use the authenticated BFF by default and fail closed when configuration or an API integration is unavailable. In-memory fixtures require `NEXT_PUBLIC_ADMIN_DATA_MODE=mock` in development; mock saves are not persistent. `NEXT_PUBLIC_ADMIN_E2E=1` forces the BFF path for browser tests.

Configure the server-only variables listed in `.env.example` through the deployment's secret manager. Keep the API private and reachable only from the BFF network; production BFF calls fail closed unless `ADMIN_API_PRIVATE_NETWORK_VERIFIED=true` is set after that network path is reviewed. Production sign-in requires Caddy to overwrite `x-auray-client-address` with its Cloudflare-verified `{client_ip}` and route through the isolated `admin-proxy` signer. Compose pins Caddy to a fixed address on an internal network, and the signer checks the TCP peer matches that address before trusting the header. It forwards only its documented browser-header allowlist, fixes `Host`, `X-Forwarded-Host` and `X-Forwarded-Proto` from the configured admin origin, and replaces the client address signature with base64url HMAC-SHA256 of `auray-admin-proxy-address-v1\0<canonical-address>` using the shared server-only `ADMIN_TRUSTED_PROXY_HMAC_KEY`. The BFF independently verifies the signature before deriving the separate rate-limit client ID; unsigned or mismatched requests fail closed. Never trust browser-supplied forwarding headers. The repository config now defines this path, but the client's VPS firewall, Cloudflare ranges, private secret handoff and deployed network still require operator verification before enabling production owner login. Do not set `ADMIN_API_PRIVATE_NETWORK_VERIFIED=true` until the private API path is actually verified.

Product media uses the authenticated same-origin BFF and owner-authorized API routes. The API validates decoded JPEG, PNG and WebP content, stores originals through the provider-agnostic storage contract, and returns only configured public media URLs. Variant stock reads and writes use the verified variant contract, with stock-only payloads and authoritative `onHand`; inventory reservations remain owned by the API. No category, product or variant delete action is exposed.

The policy UI follows the COD-407 API contract for expected draft revisions, expected active-version IDs, explicit publication confirmation, immutable history and 50-version cursor pages. It uses the authenticated fixed-route BFF in production. The preview renders only a small Markdown subset as React text and elements; supplied HTML is never executed.

Order lists and details use the authenticated same-origin BFF routes `/api/admin/orders` and `/api/admin/orders/[reference]`, backed by the verified COD-400 NestJS owner API. Guest contact correction remains unavailable until a supported owner API contract exists. Business settings use `/api/admin/settings/business`, backed by the COD-432 API contract described in [`docs/business-settings-api.md`](../../../docs/business-settings-api.md). Fulfilment and delivery quote/payment observations use the merged COD-405 owner UI and the `/api/admin/orders/[reference]/{fulfilment,delivery-quotes,delivery-payment-events}` BFF routes. Payment entries are manual observations for off-site delivery payments and do not verify gateway transactions; historical quote payment records remain attached to the original quote, with no correction or replay UI. The COD-405 implementation is merged, while production deployment and owner UAT still require separate verification.

Refund screens use the COD-408 API and BFF routes; provider execution remains subject to Bachs sandbox validation. Fulfilment reads and writes follow the merged COD-403 contract. The Playwright suite intercepts same-origin admin routes with deterministic synthetic responses; it does not verify BFF authorization, production API access, PostgreSQL behavior, deployment, or owner acceptance.

## Design references

`BRAND.md`, `DESIGN.md`, and `@auray/brand` are the approved sources for the palette, typography, logo assets, tokens and interaction patterns. The admin imports the shared token CSS from its existing `globals.css` and uses the package wordmark and self-hosted Aileron and Poiret One fonts. Product photography is not displayed until a supported media workflow is available; the current API also does not return list price or inventory aggregates, so the list does not invent those values. Variant stock remains read-only here and full stock management is tracked separately.

All privileged live writes must remain behind server-side owner authorization and NestJS validation. See `AGENTS.md` and the repository security requirements.

## Verification

Use Node 24 and pnpm 10.20.0. Run `pnpm --filter @auray/admin lint`, `typecheck`, `test`, `test:e2e`, and `build`. Admin lint, typecheck, unit and interaction tests, the proxy trust-boundary HTTP integration test, and the production build run automatically in GitHub Actions. CI also runs the focused Node HTTP test against the production Caddy configuration, signer and actual BFF routes; this does not require Playwright or a browser installation.

`pnpm --filter @auray/admin test:e2e` remains available for local QA and explicit browser verification. It starts the local development server and uses Playwright Chromium; install the browser with `pnpm --filter @auray/admin exec playwright install chromium` when needed. Browser E2E does not run automatically on each push or pull request. Passing CI demonstrates the automated checks only; it is not owner UAT, deployment verification or production acceptance. Fixtures are disposable and do not represent persistent owner data.
