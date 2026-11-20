# Admin QA coverage matrix

This matrix reflects the current `main` plus the COD-416 branch changes. Unit and interaction evidence comes from the admin Node/jsdom suite. Browser evidence comes from Playwright against the local Next.js development server and disposable in-memory fixtures. Neither proves production deployment readiness or owner acceptance.

| Area | Existing automated evidence | COD-416 browser coverage | Remaining boundary or release risk |
| --- | --- | --- | --- |
| Owner sign-in, MFA, recovery, session and logout | `admin-auth-bff.interaction.test.tsx`, `admin-sign-in.interaction.test.tsx`: login/MFA/session, CSRF/origin, host-only cookie behavior, renewal, stale sessions and retry | Verify login credential labels and submit action; no real identity provider is contacted | Production proxy address signing and private API network are not verified in this repository; run deployment security checks before enabling sign-in |
| Products and categories | `catalogue.test.tsx`, `category-dialog.interaction.test.tsx`, `product-editor.interaction.test.tsx`, `product-status.interaction.test.tsx`, `variants.interaction.test.tsx` | Responsive owner shell and navigation | Destructive and persistence behavior still needs owner UAT against an approved non-production backend |
| Media and variant stock | `product-media.interaction.test.tsx`, `variants.interaction.test.tsx`: validation, failures, retries, stale reads, serialization, focus and stock conflicts | Responsive shell only | Real R2 content checks and PostgreSQL inventory reservation concurrency are backend/integration evidence, not browser evidence |
| Orders and business settings | `orders.interaction.test.tsx`, `orders-bff.test.tsx`, `business-settings.interaction.test.tsx`: supported filters, details, safe errors, session handling, forms, version conflicts and retries | Navigate between owner order and settings routes; exercise COD-405 fulfilment, quote and manual delivery-payment flows with deterministic synthetic BFF responses; measure layouts at 375, 768, 1024 and 1440 CSS pixels | COD-400 and COD-405 are merged. Guest contact correction remains unavailable without a verified API contract. Production owner/API integration needs deployment credentials and API evidence |
| Policy drafts, preview and publication | `policies.interaction.test.tsx`: revision conflicts, safe preview, publication confirmation/history and async race handling | Responsive owner shell and navigation | Confirm behavior with the owner before publishing real policies |
| Refund review and execution | `refunds-page.interaction.test.tsx`, `refund-review.interaction.test.tsx`, `refund-bff.test.tsx`: amount confirmation, immutable retries, eligibility, audit paging, authorization and sanitized errors | Responsive owner shell and navigation | Bachs sandbox validation and production reconciliation evidence remain separate release requirements |
| Fulfilment, delivery quotes and manual payment observations | `fulfilment-bff.test.tsx` covers route admission and malformed payload rejection; API unit and PostgreSQL tests cover transition, replacement, historical quote, refund and audit invariants | Playwright covers payment-gated transitions and confirmation, parent badge refresh, NGN quote validation, accept/decline/replacement, manual payment observations, duplicate prevention, historical quote rejection, stale conflict reload/no retry, audit visibility and four-width dialog checks | COD-405 PR #52 is merged. Browser tests intercept same-origin routes and verify UI behavior; they do not execute BFF authorization or NestJS/PostgreSQL behavior. Refund history has no correction/replay UI; owner UAT and environment-level verification remain separate |
| Accessibility, responsive layout, dialogs and navigation | Existing component interaction tests cover labels, roles, keyboard category dialogs, focus restoration, error announcements and mobile nav behavior | Real browser checks verify mobile menu focus/Escape restoration, order/settings navigation, named landmarks, confirmation dialog Escape/focus restoration, no horizontal overflow at four standard widths and dialog fit | This is targeted coverage, not a full WCAG audit or assistive technology certification |
| Loading, failures and stale responses | Existing screen tests exercise loading, empty, error, retry, stale-response and duplicate-submit behavior across settings, products, orders, policies, media and refunds | Route smoke tests catch browser/runtime failures in key owner flows | Production network outages, reverse proxy behavior and backend recovery require environment-level checks |

## Prioritized browser coverage gaps

The next high-value E2E additions should exercise the owner browser against deterministic BFF responses, keeping the existing backend contract and PostgreSQL suites as separate evidence:

1. **Authentication/session expiry:** expire a session during a protected read and during a write; verify redirect/recovery behavior and that an uncertain write is not retried automatically.
2. **Refunds:** verify the reviewed amount and final confirmation, then cover pending/ambiguous outcomes and duplicate prevention without contacting Bachs.
3. **Products, variants and stock:** cover a stale stock conflict and ensure a failed save leaves the owner able to review the latest authoritative value.
4. **Media management:** cover rejected content, upload failure recovery and removal confirmation with synthetic image responses.
5. **Policies and business settings:** cover publication/version conflicts in the browser and preservation of unsaved input after recoverable failures.

These areas already have focused component/BFF tests listed above. Owner acceptance and end-to-end persistence still require the approved non-production deployment.

## Commands

From the repository root, use Node 24 and pnpm 10.20.0:

```sh
pnpm --filter @auray/admin lint
pnpm --filter @auray/admin typecheck
pnpm --filter @auray/admin test
pnpm --filter @auray/admin test:e2e
pnpm --filter @auray/admin build
```

Playwright starts the local development server and uses disposable development fixtures. Do not enter customer records or production credentials into this suite.
