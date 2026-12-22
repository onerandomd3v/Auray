# Auray Storefront

Public Next.js app (port 3000). Design rules are in the root `DESIGN.md`, and brand rules in `BRAND.md`. See `AGENTS.md` before making changes.

## Structure

| Path | What |
| --- | --- |
| `src/app/(site)/` | Public pages, wrapped in the site shell (header, footer, skip link) |
| `src/app/design-system/` | Living component reference (development only, unless `DESIGN_SYSTEM_PREVIEW=true`) |
| `src/components/ui/` | Design-system components |
| `src/components/layout/` | Shell: header, mobile menu, footer, page header |
| `src/lib/api/` | Typed NestJS public-commerce API client |
| `test/support/mock-api/` | Test-only in-memory fixtures for deterministic commerce journeys |

## Runtime data

Every runtime reads commerce data from the NestJS API. Set `AURAY_API_URL` or `AURAY_API_INTERNAL_ORIGIN`; startup shows a configuration error if neither is set. The client calls the NestJS public API (`/v1`), unwraps `{ data }` envelopes and throws `ApiError` for RFC 9457 problems. There is no runtime synthetic catalogue or checkout mode.

| Variable | Purpose |
| --- | --- |
| `AURAY_API_URL` or `AURAY_API_INTERNAL_ORIGIN` | Server-side API origin, for example `http://localhost:4000`; production Compose uses `http://api:4000`. Never exposed to the browser. |
| `AURAY_MEDIA_ORIGIN` | Public R2 media origin, **at build time**, so `next/image` can optimise product photos. Without it, product photos are still shown, just unoptimised. |
| `NEXT_PUBLIC_SITE_URL` | Public storefront origin, for absolute social preview URLs. |

How the API client behaves:
- **Caching:** every storefront page renders per request. The API client caches categories for 5 minutes and products and current policy for 60 seconds. Preview, checkout, payment start and guest orders are never cached.
- **SEO:** `robots.txt` gives crawlers page-level `noindex` metadata for the bag, checkout, receipts and saved pieces; it is not access control. The runtime sitemap lists public pages, active categories and published products.
- **Timeouts:** calls time out after 10 seconds and show a retryable error. Retrying writes is safe: checkout is idempotent by key, and payment start by token.
- **Shopper address:** the API rate-limits checkout per shopper using `CF-Connecting-IP`. The checkout action forwards that header from the request when it is a valid IP; the API must only accept it from the storefront or edge.
- **Real-data gaps:** a product may have no images yet (cards keep an empty image well), and `colorCode` is omitted when unset. The homepage promotes the newest product from its existing published-product response, or omits the promotion when the catalogue is empty.
- **Payment:** the server follows only an `https:` Bachs checkout URL. There is no local payment stand-in.

**Check a running API (read-only):**

```bash
AURAY_API_URL=http://localhost:4000 pnpm --filter @auray/storefront smoke:live
```

This lists categories and products, opens a product, reads the current policy and prices one in-stock variant with the advisory preview. It never creates an order or starts a payment.

The contract test (`test/contracts/live-contract.test.tsx`) runs the live client and bag, checkout, receipt and policy flows against the official fixtures in `docs/fixtures/public-commerce.json` on every `pnpm test`. Other tests use isolated synthetic fixtures under `test/support`; these are not imported by runtime code and cannot be enabled through environment configuration.

## Commands

```bash
pnpm --filter @auray/storefront dev
pnpm --filter @auray/storefront lint
pnpm --filter @auray/storefront typecheck
pnpm --filter @auray/storefront test
pnpm --filter @auray/storefront build
```

## Tests and smoke checks

`pnpm --filter @auray/storefront test` discovers nested `*.test.ts` and `*.test.tsx` files under `test/` with Node's test runner (`tsx`, plus `test/support/register-assets.mjs` so static image imports load):

| File | Covers |
| --- | --- |
| `journeys/interaction.test.tsx` | Customer interactions in jsdom: size selection and Add to bag, bag repricing and sold-out removal, checkout error summary focus, unchecked policy box, and private receipt link handling. |
| `journeys/journey.test.ts` | Deterministic journeys through test-only fixtures: paid receipt, failed/delayed payment, stock selling out before checkout, and private-page cache, index and referrer protection. |
| `contracts/live-contract.test.tsx` | Live HTTP client and checkout/receipt flows against the official contract fixtures. |
| `catalogue`, `cart`, `checkout`, `policy`, `receipt`, `api`, `robots`, `sitemap`, `ui` | Unit and contract tests, including API configuration and bounded SEO pagination. |

**Production smoke checks** (read-only, no orders):

```bash
STOREFRONT_URL=https://www.example.com pnpm --filter @auray/storefront smoke:site
AURAY_API_URL=https://api.example.com pnpm --filter @auray/storefront smoke:live
```

`smoke:site` checks public pages, private-page no-store/no-referrer/noindex headers, token absence, unknown-page 404, and that the removed mock-payment route returns 404. `smoke:live` checks the API from the storefront's side.

**Accessibility:** the storefront targets WCAG 2.2 AA (see DESIGN.md). Before release, check every page with a keyboard and at 375px and 1440px:
- the skip link comes first;
- the menu traps focus and Escape returns it;
- size selection works with the arrow keys;
- a failed checkout submit focuses the error summary;
- small text on olive stays at 90% ivory or more.
