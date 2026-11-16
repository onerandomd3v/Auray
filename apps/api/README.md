# Auray API

NestJS modular-monolith REST API. Commerce endpoints are added in their assigned work; this foundation provides shared HTTP behavior for future controllers.

## HTTP conventions

- DTOs use `class-validator` constraints and `class-transformer` for nested DTOs. Global validation rejects unknown properties and unsafe implicit type conversion. Add explicit nested validation metadata (`@ValidateNested` and `@Type`) for nested objects.
- Errors use RFC 9457 Problem Details (`application/problem+json`) with stable `code` and `correlationId` fields. Validation failures use `VALIDATION_FAILED` and sanitized `fieldErrors`. Unhandled errors use `INTERNAL_ERROR` and never return exception messages or stack traces.
- The API returns the `X-Correlation-ID` response header. A valid UUID supplied in `X-Correlation-ID` is reused; other values are replaced with a generated UUID.
- Request logs are one JSON object per line and include method, matched route template, status, duration and correlation ID. Unmatched paths are logged as `<unmatched>`. Query strings, bodies, headers, cookies, bearer tokens, and arbitrary unmatched paths are never logged.
- `GET /health` is liveness and preserves `{ "status": "ok", "service": "api" }`. `GET /ready` checks PostgreSQL with a 1 second bound, returning `{ "status": "ok", "service": "api" }` or HTTP 503 with `{ "status": "unavailable", "service": "api" }`. It exposes no connection details. Local development can run without `DATABASE_URL`; production requires it.

## Configuration

`PORT` defaults to `4000` and must be an integer from 1 through 65535. `DATABASE_URL` is optional in local development and required in production; when supplied it must be a PostgreSQL URL. Configuration errors name the key without printing its value. Provider credentials remain optional until their feature is implemented.

Future controllers should define DTO classes, use nested validation explicitly, throw Nest HTTP exceptions for expected failures, and let the global filter serialize them. Do not log request bodies, authorization/cookie headers, personal data, provider secrets, or database URLs.
