# Auray

Fashion-commerce platform developed by CodedDevs Technology LTD.

See the [documentation index](docs/README.md) for setup, architecture, API contracts, feature guides, security, deployment and testing.

## Applications

- `apps/web/storefront` — independent Next.js public storefront (port 3000)
- `apps/web/admin` — independent Next.js owner dashboard (port 3001)
- `apps/api` — NestJS REST API (port 4000)

## Local development

Node.js 24 and pnpm 10.20.0:

```bash
pnpm install --frozen-lockfile
pnpm dev
# individually:
pnpm --filter @auray/storefront dev
pnpm --filter @auray/admin dev
pnpm --filter @auray/api dev
```

Before starting database-backed workflows, configure `apps/api/.env.local` and start the dedicated local PostgreSQL database as described in the [development guide](docs/development/local-development.md). For a new development database, apply its migrations and manually activate the initial policy:

```bash
pnpm --filter @auray/api db:migrate
pnpm --filter @auray/api policy:activate-initial
```

`db:migrate` uses `DATABASE_MIGRATION_URL` when set and otherwise uses `DATABASE_URL`; policy activation uses `DATABASE_URL`. Before migration, verify the runtime and migration URLs both reach the intended development database, even if their credentials differ. Verify the policy command's `DATABASE_URL` separately. The activation command publishes the pinned policy from `docs/features/business-policy.md` as version 1, which checkout displays for customer acceptance. It is a manual first-run step; migrations and API startup do not activate the policy automatically. Keep the separate `auray_test` database for integration tests. See the [environment configuration guide](docs/env-guide.md) for the full variable reference and production checklist, and the [development guide](docs/development/local-development.md) for database creation, owner bootstrap, and the local workflow.

Storefront and Admin use the NestJS API at runtime. Configure their server-side API origins and, for Admin, the authenticated BFF settings in the app-specific `.env.example` files. Automated suites retain synthetic fixtures under app test directories; no runtime flag enables mock commerce or owner data.

## Background jobs

The API build also produces the independently runnable minute worker. From the built API package directory (or `/app` in the API runtime image), its production start command is:

```sh
node dist/admin-scripts/scripts/workers/run-minute-jobs.js
```

The worker schedules SendByte outbox dispatch, customer-auth cleanup and Bachs reconciliation. Schedule product-media reconciliation separately. See the [operations guide](docs/operations/deployment-and-recovery.md#scheduled-jobs-and-worker-deployment) for managed hosting and VPS commands, environment requirements and scheduling.

The optional MCP service is disabled by default. When configured, it provides scoped reads and durable business actions. Sensitive writes may use an explicitly owner-consented delegated execution scope, while customer association corrections retain fresh owner verification. A client-mediated confirmation is not independently verifiable by Auray. Business writes require deployment configuration, an explicit capability allowlist, enabled owner access/write gates and per-integration OAuth scopes. Refund initiation is unavailable. See [MCP architecture and capability boundaries](docs/integrations/mcp-architecture.md), [MCP security](docs/security/mcp-security.md), and [MCP deployment prerequisites](docs/operations/deployment-and-recovery.md) before configuring it.

## Verification

```bash
pnpm verify:workspace
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

CI runs independent Workspace, Storefront, Admin and API checks. See [product requirements](docs/features/product-requirements.md), [architecture](docs/architecture/system-architecture.md), [development setup](docs/development/local-development.md), and [operations](docs/operations/deployment-and-recovery.md) for the system and its operating guidance. Repository contribution instructions are in [`AGENTS.md`](AGENTS.md).

<hr>

<p align="left"><strong>Built and maintained by : <img src="docs/assets/codeddevs-icon-512.png" alt="CodedDevs logo" width="18" height="18" style="vertical-align: middle; transform: translateY(-1px);" /> <a href="https://codeddevs.org">CodedDevs Technology LTD</a></strong></p>
