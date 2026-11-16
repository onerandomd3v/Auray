# Auray API

NestJS modular-monolith REST API. Commerce endpoints are added in their assigned work; this foundation provides shared HTTP behavior for future controllers.

## Catalogue routes

The API serves the public catalogue at `GET /v1/catalog/categories`, `GET /v1/catalog/products`, and `GET /v1/catalog/products/:slug`. Public list routes use opaque keyset cursors (`limit` defaults to 24 and is capped at 100); filters, ordering and page selection run in PostgreSQL, then images and variants are loaded in batches for the page. Product size, color and availability filters must match the same active variant. Products are limited to published products in active categories; responses expose active variants, NGN prices in integer kobo, and only `in_stock`/`out_of_stock` availability.

Management routes are under `/v1/admin/catalog`: category create/read/update routes without deletion; product create/read/update plus a filtered, keyset-paginated list (`limit`, `cursor`, `q`, `categoryId`, `status`); product lifecycle at `PATCH /products/:id/status`; and variant read/create/update routes. These routes intentionally fail closed with `401 UNAUTHORIZED` until COD-385 provides a verified session, owner/MFA and CSRF/origin authorizer. The `CatalogueOwnerAuthorizer` DI token in `src/catalogue/owner-auth.ts` is the integration seam. It returns the verified owner principal for future audit attribution; the only permitted owner ID is the schema's single-owner ID `1`. Do not treat these endpoints as operationally authenticated before that integration is completed.

Variant management may set `onHand`; it never writes or releases `reserved` stock. Media uploads and storage-provider operations are not provided here.

## HTTP conventions

- DTOs use `class-validator` constraints and `class-transformer` for nested DTOs. Global validation rejects unknown properties and unsafe implicit type conversion. Add explicit nested validation metadata (`@ValidateNested` and `@Type`) for nested objects.
- Errors use RFC 9457 Problem Details (`application/problem+json`) with stable `code` and `correlationId` fields. Validation failures use `VALIDATION_FAILED` and sanitized `fieldErrors`. Unhandled errors use `INTERNAL_ERROR` and never return exception messages or stack traces.
- The API returns the `X-Correlation-ID` response header. A valid UUID supplied in `X-Correlation-ID` is reused; other values are replaced with a generated UUID.
- Request logs are one JSON object per line and include method, matched route template, status, duration and correlation ID. Unmatched paths are logged as `<unmatched>`. Query strings, bodies, headers, cookies, bearer tokens, and arbitrary unmatched paths are never logged.
- `GET /health` is liveness and preserves `{ "status": "ok", "service": "api" }`. `GET /ready` checks PostgreSQL with a 1 second bound, returning `{ "status": "ok", "service": "api" }` or HTTP 503 with `{ "status": "unavailable", "service": "api" }`. It exposes no connection details. Local development can run without `DATABASE_URL`; production requires it.

## Configuration

`PORT` defaults to `4000` and must be an integer from 1 through 65535. `DATABASE_URL` is optional in local development and required in production; when supplied it must be a PostgreSQL URL. Configuration errors name the key without printing its value. Provider credentials remain optional until their feature is implemented.

Future controllers should define DTO classes, use nested validation explicitly, throw Nest HTTP exceptions for expected failures, and let the global filter serialize them. Do not log request bodies, authorization/cookie headers, personal data, provider secrets, or database URLs.
