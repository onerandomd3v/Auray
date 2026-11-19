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

- **Live:** used when `AURAY_API_URL` is set. It calls the NestJS public API (`/v1`), unwraps `{ data }` envelopes and throws `ApiError` for RFC 9457 problems.
- **Mock (default):** used when `AURAY_API_URL` is unset, or when `AURAY_API_MODE=mock`. It's an in-memory version of the contract in `docs/public-commerce-api.md`, with a small synthetic catalogue using the `@auray/brand` placeholder images. It supports filters, sorting, opaque cursors, server-side totals, idempotent checkout and private guest orders.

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

Store and support details are synthetic in the mock (`support@example.invalid`). In live mode they stay empty until the owner-managed settings API (COD-432) exists. Never hard-code owner contact details.

## Commands

```bash
pnpm --filter @auray/storefront dev
pnpm --filter @auray/storefront lint
pnpm --filter @auray/storefront typecheck
pnpm --filter @auray/storefront test
pnpm --filter @auray/storefront build
```
