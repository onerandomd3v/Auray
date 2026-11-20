# Admin QA coverage matrix

This matrix reflects the current `main` plus the COD-416 branch changes. Unit and interaction evidence comes from the admin Node/jsdom suite. Browser evidence comes from Playwright against the local Next.js development server and disposable in-memory fixtures. Neither proves production deployment readiness or owner acceptance.

| Area | Existing automated evidence | COD-416 browser coverage | Remaining boundary or release risk |
| --- | --- | --- | --- |
| Owner sign-in, MFA, recovery, session and logout | `admin-auth-bff.interaction.test.tsx`, `admin-sign-in.interaction.test.tsx`: login/MFA/session, CSRF/origin, host-only cookie behavior, renewal, stale sessions and retry | Verify login credential labels and submit action; no real identity provider is contacted | Production proxy address signing and private API network are not verified in this repository; run deployment security checks before enabling sign-in |
| Products and categories | `catalogue.test.tsx`, `category-dialog.interaction.test.tsx`, `product-editor.interaction.test.tsx`, `product-status.interaction.test.tsx`, `variants.interaction.test.tsx` | Responsive owner shell and navigation | Destructive and persistence behavior still needs owner UAT against an approved non-production backend |
| Media and variant stock | `product-media.interaction.test.tsx`, `variants.interaction.test.tsx`: validation, failures, retries, stale reads, serialization, focus and stock conflicts | Responsive shell only | Real R2 content checks and PostgreSQL inventory reservation concurrency are backend/integration evidence, not browser evidence |
| Orders and business settings | `orders.interaction.test.tsx`, `orders-bff.test.tsx`, `business-settings.interaction.test.tsx`: supported filters, details, safe errors, session handling, forms, version conflicts and retries | Navigate between live-route-shaped order and settings pages; verify settings form at 375, 768, 1024 and 1440 CSS pixels | COD-400 owner integration is merged. Guest contact correction remains unavailable without a verified API contract. Production owner/API integration needs deployment credentials and API evidence |
| Policy drafts, preview and publication | `policies.interaction.test.tsx`: revision conflicts, safe preview, publication confirmation/history and async race handling | Responsive owner shell and navigation | Confirm behavior with the owner before publishing real policies |
| Refund review and execution | `refunds-page.interaction.test.tsx`, `refund-review.interaction.test.tsx`, `refund-bff.test.tsx`: amount confirmation, immutable retries, eligibility, audit paging, authorization and sanitized errors | Responsive owner shell and navigation | Bachs sandbox validation and production reconciliation evidence remain separate release requirements |
| Fulfilment, delivery quotes and manual payment observations | `fulfilment-bff.test.tsx` covers narrow route admission and malformed payload rejection for merged COD-403 APIs | Not covered while COD-405 PR #52 is open and unmerged | Keep COD-405 pending. After merge, add UI E2E for fulfilment transitions, quote replacement, manual delivery payment evidence and the merged contract |
| Accessibility, responsive layout, dialogs and navigation | Existing component interaction tests cover labels, roles, keyboard category dialogs, focus restoration, error announcements and mobile nav behavior | Real browser checks verify mobile menu focus/Escape restoration, navigation, landmarks and no horizontal overflow at four standard widths | This is targeted coverage, not a full WCAG audit or assistive technology certification |
| Loading, failures and stale responses | Existing screen tests exercise loading, empty, error, retry, stale-response and duplicate-submit behavior across settings, products, orders, policies, media and refunds | Route smoke tests catch browser/runtime failures in key owner flows | Production network outages, reverse proxy behavior and backend recovery require environment-level checks |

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
