# Auray release acceptance — COD-417

**Status:** Preparation only. Production release, client acceptance, and handover are not yet verified.

**Basis:** [Approved requirements](product-requirements.md), [decisions](decisions.md), [operations](operations.md), [testing](testing.md), and the separately held signed agreement/approved TDD. Use the executed private agreement as the commercial source of truth; do not commit confidential agreements or credentials.

## Evidence register

Record each result using the actual release, environment, date, verifier, outcome (Pass / Fail / Not run / Blocked), and a link to a non-sensitive artifact. A merged PR or green CI is implementation evidence, not live acceptance evidence.

| Gate | Acceptance evidence required | Result | Evidence |
| --- | --- | --- | --- |
| Scope | Reconcile signed deliverables and approved TDD against shipped features; record any agreed exclusions | Not run | — |
| Public catalogue | Published categories/products, size/colour variants, prices, images, and variant stock reflect live PostgreSQL/R2; no mock fallback | Not run | — |
| Guest checkout | Name/email/phone/address, confirmation, current-policy acceptance, server-authoritative totals and stock; invalid/stale/duplicate submissions rejected | Not run | — |
| Product payment | Verified Bachs checkout, signed webhook, exact amount/currency, duplicate/replay handling, delayed/ambiguous/failed reconciliation; no paid status from redirect alone | Not run | — |
| Delivery | Delivery fee excluded from product checkout; owner records separate off-site quotes/payment observations and fulfilment without inventing gateway settlement | Not run | — |
| Receipt and privacy | Private token access, expiry/revocation, no order-reference-only access, private no-store/no-referrer behavior, documented recovery process | Not run | — |
| Email | Verified SendByte sender, sandbox/production transactional events, outbox retries and signed delivery webhooks; email failures do not reverse paid orders | Not run | — |
| Admin | Live sign-in/MFA, session/CSRF/origin protections, product/category/stock/media/order/policy/settings/refund flows and owner walkthrough | Not run | — |
| Security and infrastructure | Cloudflare/Caddy TLS and origin protection, proxy signer and private-network checks, secrets, rate limiting, logging redaction, monitoring/alerts | Not run | — |
| Data protection and recovery | Encrypted off-server backup schedule, successful isolated restore, rollback rehearsal, RPO/RTO, migration verification | Not run | — |
| Quality | Four required CI checks, relevant PostgreSQL/provider tests, manual desktop/mobile/browser/accessibility QA, production smoke | Not run | — |
| Client acceptance | Client-reviewed results, limitations and explicit final approval for the actual release | Not run | — |

## Release procedure

1. Identify the exact Git commit, image tags, deployment host/domains and the responsible release operator. Confirm authorized client VPS, DNS, accounts and approvals.
2. Review migrations, provider credentials and secret custody. Confirm backup and rollback plans; do not apply production migrations merely to complete this document.
3. Complete [COD-438](https://linear.app/codeddevs/issue/COD-438/complete-remaining-production-security-deployment-and-recovery-release) live security, provider, infrastructure, monitoring, backup/restore and recovery evidence.
4. Complete owner UAT using [the owner guide](admin-owner-guide.md), including outstanding acceptance evidence from [COD-416](https://linear.app/codeddevs/issue/COD-416/complete-admin-e2e-responsive-polish-and-owner-training-materials).
5. Perform deployed end-to-end checks for the customer, owner and negative/error paths. Log failures as issues; retest fixes.
6. Review the evidence register with the client, record any approved exceptions that do **not** weaken payment or security invariants, and obtain explicit sign-off.
7. After verified launch and payment of the agreed final balance, complete credential/access and operational handover following [the handover checklist](handover-checklist.md). Record the actual launch date and 30-day bug-fix coverage dates.

## Release decision

- **GO:** All mandatory gates pass with evidence, approved scope is reconciled, and client authorization is recorded.
- **NO-GO:** Missing/failed financial verification, private access control, backup recovery, origin security, or any unapproved critical acceptance item.
- **Pending:** The default until required live and client evidence is available. Do not infer GO from checklist preparation.

## Acceptance record

| Field | Value |
| --- | --- |
| Release version / commit | Pending |
| Deployment environment and public domains | Pending |
| Actual verification date and operator | Pending |
| Blockers / linked issues | COD-438 and outstanding owner UAT |
| Known limitations / explicitly approved exceptions | Pending |
| Client reviewer and approval reference | Pending |
| GO / NO-GO decision and decision date | Pending |
| Launch date | Pending |
| 30-day bug-fix support begins / ends | Pending |
