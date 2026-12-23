# Auray repository instructions

Read `README.md`, `docs/features/product-requirements.md`, `docs/architecture/system-architecture.md`, `docs/development/local-development.md` and relevant nested `AGENTS.md` before changes. The [documentation index](docs/README.md) maps related contracts and procedures. The signed PRD and approved TDD govern product and architecture; repository Markdown translates their approved, non-commercial technical requirements into coding-agent instructions. Do not infer new requirements from unavailable documents or claim implementation equals approval.

## Repository and Git
- Canonical repository: `onerandomd3v/Auray`; target `main` only. No long-lived development branch.
- Use a short-lived task branch with prefix `feat/`, `fix/`, `chore/`, `docs/`, `test/`, `refactor/`, `ci/`, or `security/`. **Never use `codex/`, `agent/`, `ai/`, `dev/`, `develop/`, or tool/person-name prefixes**; override automatic branch naming. One focused PR to `main` per change; update from `main`, resolve reviews, and squash merge. No direct pushes or automatic merges.
- Document actual verification, risk and impact in each PR.
- Use separate Git worktrees for parallel implementation work; avoid multiple agents editing the same worktree.
- Preserve app boundaries: `apps/web/storefront`, `apps/web/admin`, `apps/api`; avoid unnecessary shared packages.
- Never change approved product or architecture requirements, introduce services, or reinterpret client policy without approval. Do not silently expand contract terms; approved follow-on requirements must be reconciled with the signed PRD/SOW by the project owner before delivery claims.
- Treat provider sandbox and deployment checks as evidence gates. Do not infer provider capabilities or production readiness from unit tests, configuration, or local runs alone.
- No secrets, private client documents, customer data, or credentials in Git; no production access or migrations without explicit authorization.

## Required technical choices
- Node.js 24, TypeScript, pnpm workspaces, standalone Next.js storefront and admin using Tailwind CSS v4, NestJS modular-monolith REST API, PostgreSQL + Drizzle ORM.
- Cloudflare proxied DNS/WAF, R2 media, client-provided VPS, Docker Compose, Caddy; provider adapters for Bachs, SendByte, object storage.
- Do not add Redis, queues, microservices, customer accounts, or shipping-provider integration by default.

## Safety and business invariants
- NestJS owns pricing, product/variant stock, guest orders, policy acceptance, authentication, payments and fulfilment. Browser data is untrusted.
- Product payment via Bachs; delivery quoted and paid outside the website. Do not confuse checkout completion with settled funds.
- Variant-level inventory reservations must be transactional and concurrency-safe. Provider expiry/late payment reconciliation is required before release.
- Verify signed Bachs webhook payloads and enforce idempotency, amount/currency matching and audit history.
- Email is required during guest checkout; no mandatory OTP. SendByte emails use an outbox and retries; email failures never reverse checkout/payment.
- New owner-authorized NGN card refund intents carry organization-borne fee terms in the NestJS domain boundary. Confirmed success must match the approved recipient amount and authoritative zero-refund-fee evidence. Preserve and reconcile historical intents using their persisted original terms. Customer and MCP refund initiation remain prohibited.
- Admin uses host-only HttpOnly Secure cookies and server-side authorization. Guest order access requires unguessable private read-only tokens.
- Only complete five-document policy bundles are official. Provisional single-document policy data must fail closed and must not be rendered or accepted by checkout. Clean it only through the guarded owner-approved operator procedure.
- Protect sensitive endpoints from CSRF, abuse and data leaks; do not log secrets, tokens or personal data.

## Development and verification
- Look at existing code before editing, use reviewed Drizzle SQL migrations, test financial/inventory/security changes with real PostgreSQL where relevant.
- Never claim CI or tests pass unless actually run. Distinguish automated test evidence from provider, deployment, and owner-acceptance evidence.
- Follow approved brand/design artifacts when available; don't invent a design system.
- Read the closest nested `AGENTS.md` for app-specific instructions.

## Documentation policy
- Repository documentation describes the software, architecture, contracts, business rules, and operational procedures.
- Never add development progress logs, task completion reports, or implementation diaries to permanent documentation.
- Never reference project management issue identifiers, Linear URLs, pull request numbers, or automated review history in documentation or source code comments.
- Development progress belongs in external project management tools and pull request discussions.
- Update existing documentation to reflect the current implementation instead of appending chronological implementation summaries.
- Document actual technical limitations honestly.
- Preserve meaningful architectural rationale and operational requirements.
- Documentation must remain useful independently of internal development history.

## References
- `docs/features/product-requirements.md`: approved product behaviours and acceptance invariants
- `docs/architecture/system-architecture.md`: boundaries and deployable components
- `docs/development/local-development.md`: local setup, verification and Git workflow
- `docs/security/security-boundaries.md`: authentication, checkout, webhook and data protection
- `docs/operations/deployment-and-recovery.md`: Cloudflare, VPS, backups, migrations and recovery
- `docs/development/agent-workflow.md`: optional specialist subagents, their authority and review
- `.codex/agents/` and [`docs/development/agent-workflow.md`](docs/development/agent-workflow.md): Luna implementation and Sol technical-advisory workflow

- `docs/testing/testing-and-verification.md`: testing and integration evidence requirements
