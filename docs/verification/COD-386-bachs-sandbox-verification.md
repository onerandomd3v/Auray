# COD-386 Bachs sandbox verification

**Result: sandbox verification blocked by unavailable credentials and CLI.** This report separates the checks run locally with deterministic fixtures from authenticated Bachs sandbox calls. No checkout, payment, refund, or provider event was sent.

## Environment checked

On 17 November 2026, the API key, webhook secret, and environment variables were absent from the current process, Windows user environment, and machine environment. The conventional `.env.local` and `apps/api/.env` files were absent. The `bachs` CLI was not installed or available on `PATH`. Values were checked only for presence; none were printed or recorded.

Official Bachs instructions require a sandbox API key for checkout, a paired CLI session for signed local event forwarding, and an eligible sandbox payment plus the `refunds:write` permission for refund checks. These prerequisites were unavailable, so no authenticated provider request was attempted. No personal data, live credentials, or signing secrets were used.

## Verification results

| Check | Result | Evidence |
| --- | --- | --- |
| NGN checkout initiation against Bachs | **Blocked** | No sandbox API key. No provider session ID, hosted URL, expiry, or provider status exists for this run. |
| Status inquiry against Bachs | **Blocked** | Requires the ID of an actual sandbox session; none was created. |
| Retry same initiation key against Bachs | **Blocked** | No Bachs request was made. The deterministic adapter test confirms the identical key and request are passed on both attempts; it does not prove Bachs-side idempotency. |
| Bachs CLI local webhook forwarding | **Blocked** | `bachs` CLI absent and no authenticated pairing available. |
| Genuinely signed sandbox webhook delivery | **Blocked** | No CLI session or Bachs webhook secret available. |
| Raw-body signature acceptance and rejection | **Passed locally with synthetic HMAC fixtures** | Focused tests verify valid raw bytes, modified bytes, invalid signatures, stale timestamps, and acceptance when a matching signature appears after another `v1` signature. These are local verifier tests, not Bachs delivery evidence. |
| Duplicate event identity and normalization | **Passed locally with synthetic payloads** | Repeated event payloads preserve the same provider event ID; success, underpayment, expiry, and cancellation normalization are covered. The adapter returns the identifier for the payment workflow to deduplicate; it does not itself persist/deduplicate events. |
| Sandbox host and production order/inventory separation | **Passed at adapter boundary only** | A deterministic test asserts that the default Bachs host is `sandbox-api.bachs.io`, and the adapter has no database or inventory dependency. No production order or inventory was accessed. No authenticated production-safety test was attempted. |
| Simulated refund, permission, and refund status inquiry | **Blocked** | No eligible sandbox charge or key with refund permission. Existing local tests cover the NGN bank-transfer restriction, permission error normalization, and response normalization with mocks only. |
| Sanitized provider request/response evidence | **None available** | No provider request/response was made. Local tests use synthetic fixture values only. |

## Locally executed checks

The expanded `apps/api/test/provider-adapters.test.ts` suite covers default sandbox routing, NGN decimal conversion, stable initiation key propagation, inquiry normalization, webhook signatures, stale timestamp rejection, duplicate event identifiers, refund restrictions, and safe provider errors. It does not claim real merchant-account behavior.

Executed locally on the verification branch:

- `pnpm --filter @auray/api exec tsx --test test/provider-adapters.test.ts` — **passed, 10/10**.
- `pnpm --filter @auray/api typecheck` — **passed**.
- `pnpm --filter @auray/api lint` — **passed**.
- `pnpm --filter @auray/api build` — **passed**.
- `pnpm --filter @auray/api test` — **29 passed, 1 failed**. The only failure is the existing PostgreSQL migration integration test, which asserts that `AURAY_TEST_DATABASE_URL` is configured. This checkout has no `.env.local` and that variable is absent. No database was created or modified.

## Follow-up required to complete sandbox verification

Provide a sandbox-only Bachs API key and webhook-signing capability, with permission to create a low-value NGN sandbox checkout and (if desired) use Bachs' simulated refund outcome. Install and pair the Bachs CLI to forward signed events to a local isolated verification endpoint. Do not use production credentials. Until those prerequisites are available and the calls are executed, COD-386's authenticated checkout, inquiry, webhook-delivery, idempotency, and refund verification remains **incomplete**.
