# Auray documentation

Auray is a fashion-commerce platform with separate Storefront, Admin and API applications. Use this index to find the approved engineering requirements, local setup instructions, technical contracts and operating procedures.

## Start here

If you are new to the repository, follow these guides in order:

1. [Product requirements](features/product-requirements.md) — understand the customer and owner journeys, approved scope and business invariants.
2. [System architecture](architecture/system-architecture.md) — learn how the three applications, PostgreSQL and provider adapters fit together.
3. [Local development](development/local-development.md) — set up the workspace, isolated PostgreSQL, initial policy and owner account, then run the applications. Use the [environment configuration guide](env-guide.md) alongside this procedure.
4. [Testing and verification](testing/testing-and-verification.md) — run the relevant checks and understand the test directories and release evidence.
5. [Repository instructions](../AGENTS.md) — follow the contribution, security and review requirements when making changes.

For everyday owner tasks, start with the [Admin owner guide](features/admin-owner-guide.md). For deployment or recovery, start with the [deployment and recovery standard](operations/deployment-and-recovery.md) and the [environment configuration guide](env-guide.md).

## Development

- [Local development](development/local-development.md) — prerequisites, PostgreSQL setup, application commands, script layout and engineering workflow.
- [Environment configuration](env-guide.md) — local, test, managed cloud and VPS settings and verification.
- [Coding agent workflow](development/agent-workflow.md) — specialist roles and review boundaries.
- [Geographic reference data](development/geographic-data.md) — data provenance, checkout behavior and snapshot maintenance.

Application-specific setup is also documented in the [API README](../apps/api/README.md), [Admin README](../apps/web/admin/README.md) and [Storefront README](../apps/web/storefront/README.md). UI work follows [BRAND.md](../BRAND.md) and [DESIGN.md](../DESIGN.md).

## Architecture

- [System architecture](architecture/system-architecture.md) — application responsibilities, deployment boundaries, provider adapters and commerce invariants.

## API contracts

- [Public commerce API](api/public-commerce-api.md) and [OpenAPI 3.1 specification](api/public-commerce.openapi.json) — storefront catalogue, checkout, policy, payment and private-order contracts.
- [Admin orders API](api/admin-orders-api.md) — owner order reads, fulfilment queue and permitted corrections.
- [Business settings API](api/business-settings-api.md) — owner-managed business information and public store information.
- [Fulfilment API](api/fulfilment-api.md) — owner fulfilment, delivery quotes and off-platform payment observations.

## Features and business rules

- [Product requirements](features/product-requirements.md) — approved product scope and acceptance invariants.
- [Policy sources](policies/README.md) — five finalized Markdown documents used for owner publication.
- [Historical business policy](features/business-policy.md) — preserved hash-pinned legacy source, retired from current publication.
- [Policy versioning](features/policy-versioning.md) — bundle structure, owner publication for empty and active databases, immutable versions, checkout acceptance and historical provenance.
- [Guest order lifecycle](features/guest-order-lifecycle.md) — checkout, stock reservations, payment reconciliation and private receipt access.
- [Customer management](features/customer-management.md) — internal customer records, association and owner API.
- [Customer order portal](features/customer-order-portal.md) — passwordless authentication, order grants, refund projections and release gates.
- [Admin owner guide](features/admin-owner-guide.md) — daily owner use of the dashboard.
- [Admin analytics](features/admin-analytics.md) — dashboard metrics, reporting periods, endpoint contracts and financial semantics.
- [Analytics query integration](features/analytics-query-integration.md), [inventory analytics integration](features/inventory-analytics-integration.md) and [operations analytics integration](features/operations-analytics-integration.md) — query composition and specialized reporting boundaries.

## Integrations

- [Provider adapters](integrations/provider-adapters.md) — Bachs, SendByte and Cloudflare R2 boundaries and verification.
- [MCP architecture](integrations/mcp-architecture.md) — transport, OAuth, module and execution boundaries.
- [MCP capability inventory](integrations/mcp-tool-inventory.md) — supported tools, scopes and operation contracts.

## Security

- [Security boundaries](security/security-boundaries.md) — authentication, access control, payment and data protection invariants.
- [Admin authentication](security/admin-authentication.md) — owner session, MFA, recovery and BFF contract.
- [MCP security](security/mcp-security.md) — OAuth, consent, authorization and execution safeguards.

## Operations

- [Deployment and recovery](operations/deployment-and-recovery.md) — VPS topology, managed hosting including Railway and Pxxl, worker and job commands, migrations, key rotation, backups and recovery.
- [Category hierarchy rollout](operations/category-hierarchy-rollout.md) — owner-reviewed transition of legacy category assignments.
- [Infrastructure README](../infra/README.md) and [backup and restore procedures](../infra/backup/README.md) — repository infrastructure and operational commands.

## Testing

- [Testing and verification](testing/testing-and-verification.md) — suite organization, coverage, CI and external verification boundaries.
- [Admin QA matrix](testing/admin-qa-matrix.md) — automated and browser evidence for owner workflows.

## Fixtures and assets

- [Public commerce fixtures](fixtures/public-commerce.json) — synthetic examples mirrored from the OpenAPI specification and checked by the contract suite.
- [Documentation assets](assets/) — repository documentation images.
