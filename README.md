# Auray

Fashion-commerce platform developed by CodedDevs Technology LTD.

## Applications
- `apps/web/storefront` — independent Next.js public storefront (port 3000)
- `apps/web/admin` — independent Next.js owner dashboard (port 3001)
- `apps/api` — NestJS REST API (port 4000)

## Project status
Product requirements and technical architecture are **approved**. The repository now contains substantial catalogue, inventory, checkout, payment, admin authentication, policy, media, email and persistence implementations. Local real-data integration and provider/deployment acceptance remain in progress; passing automated checks does not prove a connected deployment. This is implementation status, **not pending architecture approval**.

Bachs and SendByte sandbox behaviour and the client's actual VPS/domain require integration-time verification. Agents must not guess provider capabilities or revisit approved decisions; escalate only a genuine conflict, unavailable external input, or consequential new requirement. The public repository contains non-commercial implementation guidance; signed client contracts remain private.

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

Before starting database-backed workflows, configure `apps/api/.env.local` and start the dedicated local PostgreSQL database as described in the [development guide](docs/development.md). For a new development database, apply its migrations and manually activate the initial policy:

```bash
pnpm --filter @auray/api db:migrate
pnpm --filter @auray/api policy:activate-initial
```

Both commands use `DATABASE_URL`, so verify it points to the intended development database before running them. The activation command publishes the pinned policy from `docs/business-policy.md` as version 1, which checkout displays for customer acceptance. It is a manual first-run step; migrations and API startup do not activate the policy automatically. Keep the separate `auray_test` database for integration tests. See the [development guide](docs/development.md) for database creation, owner bootstrap, and the full local workflow.

## Verification

```bash
pnpm verify:workspace
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

CI runs independently for Workspace, Storefront, Admin and API. Start with [agent instructions](AGENTS.md), [approved product requirements](docs/product-requirements.md), [architecture](docs/architecture.md), [engineering decisions](docs/decisions.md), and [development](docs/development.md).

`main` is the only permanent branch. Short-lived PR branches must follow the naming standard in `AGENTS.md`; no `codex/` branches. Issue tracking happens through assigned Linear work when authorized.
