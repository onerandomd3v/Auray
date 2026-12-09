# Admin QA coverage

This matrix describes automated evidence available in the current repository. Unit and interaction tests use Node/jsdom; the optional Playwright suite runs against the local Next.js app with disposable synthetic responses. Neither browser suite proves production deployment readiness, persistent owner data or owner acceptance.

| Area | Automated evidence | What it does not establish |
| --- | --- | --- |
| Owner sign-in, MFA, recovery, session and logout | `admin-auth-bff.interaction.test.tsx`, `admin-sign-in.interaction.test.tsx`; BFF session, cookie, CSRF/origin and recovery cases; proxy trust-boundary integration in CI | Deployed proxy identity signing, private API route or reviewed HTTPS+BFF-key transport, production secret handoff, or actual owner acceptance |
| Products, categories, variants and stock | `catalogue.test.tsx`, category/product/variant interaction tests; validation, save, stale-response and stock-conflict behavior | Owner approval of product data or production persistence |
| Media | `product-media.interaction.test.tsx`: validation, failure recovery, serialization and preview lifecycle | Real deployed R2 object access, production authorization and media recovery |
| Orders and business settings | `orders.interaction.test.tsx`, `orders-bff.test.tsx`, `business-settings.interaction.test.tsx`: supported filters, details, safe errors, session handling, version conflicts and retries | Guest contact correction (no owner mutation route is exposed), production network behavior or owner acceptance |
| Policies | `policies.interaction.test.tsx`: draft revisions, safe preview, publication confirmation/history and asynchronous race handling | Real production policy copy approval or deployment state |
| Refunds | `refunds-page.interaction.test.tsx`, `refund-review.interaction.test.tsx`, `refund-bff.test.tsx`: eligibility, amount confirmation, idempotent intent, audit paging, authorization and sanitized errors | Production merchant permissions, live refund execution, reconciliation or owner acceptance |
| Fulfilment and off-site delivery observations | `fulfilment-bff.test.tsx` checks route admission and malformed payloads; API unit/PostgreSQL tests cover transitions, quote replacement, historical scope and audit invariants; Playwright exercises confirmation and conflict flows | Browser interception does not execute NestJS authorization or PostgreSQL; manual delivery entries are not gateway verification |
| Accessibility and responsive behavior | Component tests cover labels, roles, keyboard dialogs, focus restoration and announcements; Playwright checks mobile navigation, landmarks, dialogs and overflow at standard widths | Full WCAG audit or assistive technology certification |
| Loading, failures and stale responses | Screen tests cover loading, empty, error, retry, stale-response and duplicate-submit behavior across owner screens | Production outages, monitoring, backend recovery or deployed reverse-proxy behavior |

## Commands

From the repository root, use Node 24 and pnpm 10.20.0:

```sh
pnpm --filter @auray/admin lint
pnpm --filter @auray/admin typecheck
pnpm --filter @auray/admin test
pnpm --filter @auray/admin test:e2e
pnpm --filter @auray/admin build
```

The Playwright suite uses disposable development fixtures. Do not enter customer records or production credentials. Production checks and owner UAT remain separate release evidence; track outstanding tasks in Linear.
