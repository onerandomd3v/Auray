# Auray Storefront

Public Next.js app (port 3000). Design rules are in the root `DESIGN.md`, and brand rules in `BRAND.md`. See `AGENTS.md` before making changes.

## Structure

| Path | What |
| --- | --- |
| `src/app/(site)/` | Public pages, wrapped in the site shell (header, footer, skip link) |
| `src/app/design-system/` | Living component reference (development only, unless `DESIGN_SYSTEM_PREVIEW=true`) |
| `src/components/ui/` | Design-system components |
| `src/components/layout/` | Shell: header, mobile menu, footer, page header |
| `src/lib/api/` | Typed public commerce API: `types.ts`, live client `http.ts`, mock `mock/` |

## Data: live API or mock

Server components call `api()` from `src/lib/api`:

- **Live:** the default in local development and production. Set `AURAY_API_URL` or `AURAY_API_INTERNAL_ORIGIN`; startup fails with a configuration error if neither is set. It calls the NestJS public API (`/v1`), unwraps `{ data }` envelopes and throws `ApiError` for RFC 9457 problems.

### Live mode

| Variable | Purpose |
| --- | --- |
| `AURAY_API_URL` or `AURAY_API_INTERNAL_ORIGIN` | API origin, server-side only (for example `http://localhost:4000`). Production compose sets `AURAY_API_INTERNAL_ORIGIN=http://api:4000`. Never exposed to the browser. Production requires one of these origins and rejects `AURAY_API_MODE=mock`. |
| `AURAY_MEDIA_ORIGIN` | Public R2 media origin, **at build time**, so `next/image` can optimise product photos (for example `https://media.example.com`). Without it, product photos are still shown, just unoptimised. |
| `NEXT_PUBLIC_SITE_URL` | Public storefront origin, for absolute social preview URLs. |

How the live client behaves:
- **Caching:** every storefront page renders per request (nothing is baked in at build time). The API client caches categories for 5 minutes and products and the current policy for 60 seconds, so a new publication appears within a minute. Preview, checkout, payment start and guest orders are never cached.
- **SEO:** `robots.txt` lets crawlers read page-level `noindex` metadata for the bag, checkout, receipts and saved pieces; it is not access control. The runtime sitemap lists public pages, every active category and every published product from the live catalogue. The manifest provides the app name, colours and icons.
- **Timeouts:** every API call is abandoned after 10 seconds and shown as a retryable error. Retrying writes is safe: checkout is idempotent by key, and payment start is idempotent by token.
- **Shopper address:** the API rate-limits checkout per shopper using `CF-Connecting-IP`. The checkout action forwards that header from the incoming request when it is a valid IP, which Cloudflare sets at the edge. The API must only accept that header from the storefront or the edge.
- **Real-data gaps:** a product may have no images yet (cards keep an empty image well), and `colorCode` is omitted when unset.
- **Payment:** the server follows only an `https:` Bachs checkout URL. The local stand-in page (`/checkout/mock-payment`) returns 404 in live mode.

**Check a running API (read-only):**

```bash
AURAY_API_URL=http://localhost:4000 pnpm --filter @auray/storefront smoke:live
```

It lists categories and products, opens a product, reads the current policy and prices one in-stock variant with the advisory preview. It never creates an order or starts a payment.

The contract test (`test/live-contract.test.tsx`) runs the live client and the bag, checkout, receipt and policy flows against the official fixtures in `docs/fixtures/public-commerce.json` on every `pnpm test`.
- **Mock (development only):** selected only when `AURAY_API_MODE=mock` is explicitly set. It's an in-memory version of the contract in `docs/public-commerce-api.md`, with a small synthetic catalogue using the `@auray/brand` placeholder images. It supports filters, sorting, opaque cursors, server-side totals, idempotent checkout and private guest orders. Production ignores the mock flag and requires a configured API origin.

Set `AURAY_MOCK_LATENCY_MS=600` to see the loading states.

### Mock scenarios

Trigger these at checkout with the customer email:

| Email | Result |
| --- | --- |
| `stale-policy@mock.test` | 409 `POLICY_VERSION_STALE` |
| `out-of-stock@mock.test` | 409 `AVAILABILITY_CHANGED` |
| `rate-limited@mock.test` | 429 `RATE_LIMITED` (Retry-After 30) |
| `unavailable@mock.test` | 503 `SERVICE_UNAVAILABLE` |
| `payment-pending@mock.test` | Order is created, but the payment page isn't ready on the first try ("Continue to payment") |
| any invalid email | 422 `VALIDATION_FAILED` |

**Payment in mock mode:** "Place order and pay" opens `/checkout/mock-payment`, a development-only stand-in for the Bachs hosted checkout (it returns 404 when the live API is configured). Choose to pay, pay with a delayed confirmation (the return page polls until it confirms), fail, or cancel. Every option returns to `/checkout/return?status=success`, which the return page ignores by design: it shows only what the private order says.

Adding a sold-out variant (for example, any Tailored Black Blazer) gives 409 `AVAILABILITY_CHANGED`.

Preset private orders use the token `mock-guest-token-for-preset-orders`. Open them as private links, for example `/receipt/AUR-MOCK-PAID#t=mock-guest-token-for-preset-orders`:
- `AUR-MOCK-PENDING`: payment processing
- `AUR-MOCK-FAILED`: payment failed
- `AUR-MOCK-PAID`: paid; processing; delivery fee unpaid

Store and support details are synthetic in the mock (`support@example.invalid`). Live mode reads them from the owner-managed business settings API and leaves them empty until the owner initializes those settings. Never hard-code owner contact details.

## Commands

```bash
pnpm --filter @auray/storefront dev
pnpm --filter @auray/storefront lint
pnpm --filter @auray/storefront typecheck
pnpm --filter @auray/storefront test
pnpm --filter @auray/storefront build
```

## Tests and smoke checks

`pnpm --filter @auray/storefront test` runs every file in `test/` with Node's test runner (`tsx`, plus `test/register-assets.mjs` so static image imports load):

| File | Covers |
| --- | --- |
| `interaction.test.tsx` | Customer interactions in jsdom with Testing Library: size selection and Add to bag, bag repricing and sold-out removal, checkout error summary focus, the unchecked policy box, and opening a private receipt link (token stripped from the address bar). |
| `journey.test.ts` | Journeys through every layer on the mock API: browse to paid receipt, failed payment, delayed confirmation, stock selling out before checkout, and private-page cache, index and referrer protection. |
| `live-contract.test.tsx` | The live HTTP client and flows against the official contract fixtures. |
| `catalogue`, `cart`, `checkout`, `policy`, `receipt`, `api`, `robots`, `sitemap`, `ui` | Unit tests for each area, including production API configuration and bounded SEO pagination. |

**Production smoke checks** (read-only, no orders):

```bash
STOREFRONT_URL=https://www.example.com pnpm --filter @auray/storefront smoke:site
AURAY_API_URL=https://api.example.com pnpm --filter @auray/storefront smoke:live
```

`smoke:site` checks the following on a deployed storefront:
- public pages render;
- `/checkout`, `/checkout/return` and `/receipt/*` send `no-store`, `no-referrer` and `noindex`, and contain no token;
- unknown pages return 404;
- the mock payment page is unreachable in live mode.

Use `SMOKE_MODE=mock` against a local mock-mode server. `smoke:live` checks the API from the storefront's side (see Live mode).

**Accessibility:** the storefront targets WCAG 2.2 AA (see DESIGN.md). Before release, check every page with a keyboard and at 375px and 1440px:
- the skip link comes first;
- the menu traps focus and Escape returns it;
- size selection works with the arrow keys;
- a failed checkout submit focuses the error summary;
- small text on olive stays at 90% ivory or more.
