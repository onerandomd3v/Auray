# COD-386 Bachs sandbox verification

**Result: authenticated Bachs sandbox verification remains blocked by unavailable credentials and CLI.** This report separates checks run locally with deterministic fixtures from authenticated Bachs sandbox calls. No Bachs account request or event was sent; only synthetic signed payloads were posted to the loopback-only receiver.

## Environment checked

On 17 November 2026, the API key, webhook secret, and environment variables were absent from the current process, Windows user environment, and machine environment. The conventional `.env.local` and `apps/api/.env` files were absent. The CLI was initially missing; after installation, `bachs 0.2.5` was paired with `bachs login --sandbox`, and sanitized `bachs whoami` output confirmed the sandbox environment and API base. CLI credentials are stored in `C:\Users\HP\.config\bachs\config.json`; its ACL grants access only to the current user, SYSTEM and local Administrators, and its contents were not read or recorded. The CLI session signing secret has not been generated because `bachs listen` has not been started. Provider environment values were checked only for presence; none were printed or recorded.

Official Bachs instructions require a sandbox API key for adapter checkout calls, a paired CLI session for signed local event forwarding, and an eligible sandbox payment plus the `refunds:write` permission for refund checks. CLI sandbox pairing is now complete, but no adapter API key is configured, no `bachs listen` forwarding session has been started, and no eligible sandbox payment exists. No authenticated provider API request or forwarded event has been attempted. No personal data, live credentials, or signing secrets were used.

## Verification results

| Check | Result | Evidence |
| --- | --- | --- |
| NGN checkout initiation against Bachs | **Blocked** | No sandbox API key. No provider session ID, hosted URL, expiry, or provider status exists for this run. |
| Status inquiry against Bachs | **Blocked** | Requires the ID of an actual sandbox session; none was created. |
| Retry same initiation key against Bachs | **Blocked** | No Bachs request was made. The deterministic adapter test confirms the identical key and request are passed on both attempts; it does not prove Bachs-side idempotency. |
| Local isolated webhook receiver | **Passed with synthetic fixtures** | `pnpm --filter @auray/api bachs:webhook:listen` starts a receiver at `http://127.0.0.1:4179/webhooks/bachs`, bound only to `127.0.0.1`. It verifies the raw body with the existing Bachs adapter, returns normalized event metadata, and explicitly reports `processed: false`; it has no database/order/inventory dependency. |
| Bachs CLI sandbox pairing | **Passed** | Installed `bachs 0.2.5`; `bachs login --sandbox` completed after the user approved the matching pairing request. `bachs whoami` confirmed sandbox. |
| Bachs CLI local webhook forwarding | **Blocked / not run** | The CLI is paired, but no `bachs listen` session has been started; therefore no session signing secret exists and no authenticated event has been forwarded. The intended target is `127.0.0.1:4179/webhooks/bachs`. |
| Genuinely signed sandbox webhook delivery | **Blocked** | Requires starting the paired CLI forwarding session and passing that session's signing secret to the local receiver. |
| Raw-body signature acceptance and rejection | **Passed locally with synthetic HMAC fixtures** | Focused tests verify valid raw bytes, modified bytes, invalid signatures, stale timestamps, and acceptance when a matching signature appears after another `v1` signature. These are local verifier tests, not Bachs delivery evidence. |
| Duplicate event identity and normalization | **Passed locally with synthetic payloads** | Repeated event payloads preserve the same provider event ID; success, underpayment, expiry, and cancellation normalization are covered. The adapter returns the identifier for the payment workflow to deduplicate; it does not itself persist/deduplicate events. |
| Sandbox host and production order/inventory separation | **Passed at adapter boundary only** | A deterministic test asserts that the default Bachs host is `sandbox-api.bachs.io`, and the adapter has no database or inventory dependency. No production order or inventory was accessed. No authenticated production-safety test was attempted. |
| Simulated refund, permission, and refund status inquiry | **Blocked** | No eligible sandbox charge or key with refund permission. Existing local tests cover the NGN bank-transfer restriction, permission error normalization, and response normalization with mocks only. |
| Sanitized provider request/response evidence | **None available** | No provider request/response was made. Local tests use synthetic fixture values only. |

## Locally executed checks

The expanded `apps/api/test/provider-adapters.test.ts` suite covers default sandbox routing, NGN decimal conversion, stable initiation key propagation, inquiry normalization, webhook signatures, stale timestamp rejection, duplicate event identifiers, refund restrictions, and safe provider errors. The isolated receiver tests cover valid signatures, invalid and stale signatures, malformed JSON, unrelated routes, and repeated event IDs without processing. These tests do not claim real merchant-account behavior.

Executed locally on the verification branch:

- `pnpm --filter @auray/api exec tsx --test test/provider-adapters.test.ts` — **passed, 10/10**.
- `pnpm --filter @auray/api exec tsx --test test/local-bachs-webhook-server.test.ts` — **passed, 3/3**.
- Local listener smoke test using a synthetic signing secret on loopback port `41879` — **passed**; a signed fixture returned HTTP 200 with normalized event fields and `processed: false`, then the listener was stopped.
- `pnpm --filter @auray/api typecheck` — **passed**.
- `pnpm --filter @auray/api lint` — **passed**.
- `pnpm --filter @auray/api build` — **passed**.
- `pnpm --filter @auray/api test` — **32 passed, 1 failed**. The only failure is the existing PostgreSQL migration integration test, which asserts that `AURAY_TEST_DATABASE_URL` is configured. This checkout has no `.env.local` and that variable is absent. No database was created or modified.

## Local receiver usage

The local Bachs dashboard form is not needed for CLI forwarding. In one terminal, run `bachs listen --forward-to 127.0.0.1:4179/webhooks/bachs` after the CLI is installed and paired to the sandbox account. Keep the session signing secret local, set it as `BACHS_WEBHOOK_SECRET` in the ignored repository-root `.env.local`, then start `pnpm --filter @auray/api bachs:webhook:listen` in a second terminal. The receiver binds to loopback and never processes payment state. A synthetic CLI event can be triggered with `bachs trigger collection.succeeded`; this has not been run because the CLI and pairing are unavailable.

## Follow-up required to complete sandbox verification

Provide a sandbox-only Bachs API key and webhook-signing capability, with permission to create a low-value NGN sandbox checkout and (if desired) use Bachs' simulated refund outcome. Install and pair the Bachs CLI to forward signed events to a local isolated verification endpoint. Do not use production credentials. Until those prerequisites are available and the calls are executed, COD-386's authenticated checkout, inquiry, webhook-delivery, idempotency, and refund verification remains **incomplete**.
