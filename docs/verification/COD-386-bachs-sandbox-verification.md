# COD-386 Bachs sandbox verification

**Result: authenticated Bachs sandbox verification remains blocked by unavailable credentials and CLI.** This report separates checks run locally with deterministic fixtures from authenticated Bachs sandbox calls. No Bachs account request or event was sent; only synthetic signed payloads were posted to the loopback-only receiver.

## Environment checked

On 17 November 2026, the API key and webhook secret were initially absent from the current process, Windows user environment, and machine environment. The user later placed a sandbox-prefixed API key in `apps/api/.env.local`; because Auray loads the repository-root `.env.local`, the key entry was moved there without displaying it. `bachs whoami` using that key confirmed `sandbox-api.bachs.io`. A browser pairing attempt for the intended account was denied by Bachs and the CLI remains logged out. No CLI session signing secret has been generated because `bachs listen` has not been started. Key values were checked only for prefix/presence and were never printed or recorded.

Official Bachs instructions require `payments:write` for checkout creation and a local CLI session for signed event forwarding. The sandbox key authenticates but the adapter receives a permission failure when creating a checkout; no session was created. A simulated refund also requires an eligible sandbox charge and `refunds:write`. No personal data, live credentials, or signing secrets were used.

## Verification results

| Check | Result | Evidence |
| --- | --- | --- |
| Sandbox API key environment/authentication | **Passed** | Key prefix was verified as sandbox without outputting it. Sanitized `bachs whoami` confirmed the sandbox API base. |
| NGN checkout initiation against Bachs | **Blocked by provider permission rejection** | `pnpm --filter @auray/api bachs:sandbox:checkout` called the existing adapter with a unique idempotency key, NGN 10.00 and synthetic email; it returned normalized `ProviderError kind=permission`. No checkout session was returned or created. The key may lack `payments:write`; confirm the sandbox key scope before retrying. |
| Status inquiry against Bachs | **Blocked** | No session was created, so there is no provider session ID to inquire. |
| Retry same initiation key against Bachs | **Blocked** | The initial checkout was rejected before a session existed. Deterministic adapter tests confirm the same key is sent on retry, but no provider-side idempotency result exists. |
| Local isolated webhook receiver | **Passed with synthetic fixtures** | `pnpm --filter @auray/api bachs:webhook:listen` starts a receiver at `http://127.0.0.1:4179/webhooks/bachs`, bound only to `127.0.0.1`. It verifies the raw body with the existing Bachs adapter, returns normalized event metadata, and explicitly reports `processed: false`; it has no database/order/inventory dependency. Oversized chunked request coverage confirms the client receives HTTP 413 after the request body is drained. |
| Bachs CLI browser pairing | **Blocked / denied** | The intended sandbox browser pairing attempt returned `the request was denied`; the local CLI config is logged out. The CLI can authenticate using `BACHS_API_KEY` environment input, as confirmed by the sanitized sandbox `whoami`, but no saved browser pairing exists. |
| Bachs CLI local webhook forwarding | **Blocked / not run** | No `bachs listen` session has been started; therefore no session signing secret exists and no event has been forwarded. The intended target is `127.0.0.1:4179/webhooks/bachs`. |
| Genuinely signed sandbox webhook delivery | **Blocked** | Requires a valid sandbox CLI session/key with local forwarding permission and passing the session signing secret to the local receiver. |
| Raw-body signature acceptance and rejection | **Passed locally with synthetic HMAC fixtures** | Focused tests verify valid raw bytes, modified bytes, invalid signatures, stale timestamps, and acceptance when a matching signature appears after another `v1` signature. These are local verifier tests, not Bachs delivery evidence. |
| Duplicate event identity and normalization | **Passed locally with synthetic payloads** | Repeated event payloads preserve the same provider event ID; success, underpayment, expiry, and cancellation normalization are covered. The adapter returns the identifier for the payment workflow to deduplicate; it does not itself persist/deduplicate events. |
| Sandbox host and production order/inventory separation | **Passed at adapter boundary only** | A deterministic test asserts that the default Bachs host is `sandbox-api.bachs.io`, and the adapter has no database or inventory dependency. No production order or inventory was accessed. No authenticated production-safety test was attempted. |
| Simulated refund, permission, and refund status inquiry | **Blocked** | No eligible sandbox charge or key with refund permission. Existing local tests cover the NGN bank-transfer restriction, permission error normalization, and response normalization with mocks only. |
| Sanitized provider request/response evidence | **None available** | No provider request/response was made. Local tests use synthetic fixture values only. |

## Locally executed checks

The expanded `apps/api/test/provider-adapters.test.ts` suite covers default sandbox routing, NGN decimal conversion, stable initiation key propagation, inquiry normalization, webhook signatures, stale timestamp rejection, duplicate event identifiers, refund restrictions, and safe provider errors. The isolated receiver tests cover valid signatures, invalid and stale signatures, malformed JSON, unrelated routes, and repeated event IDs without processing. These tests do not claim real merchant-account behavior.

Executed locally on the verification branch:

- `pnpm --filter @auray/api exec tsx --test test/provider-adapters.test.ts` — **passed, 10/10**.
- `pnpm --filter @auray/api exec tsx --test test/local-bachs-webhook-server.test.ts test/provider-adapters.test.ts` — **passed, 14/14** after the review fix. This includes oversized chunked-body HTTP 413 delivery and explicit `evt_1` assertions for both normalized deliveries; the stale-timestamp test signs the stale timestamp itself.
- `pnpm --filter @auray/api bachs:sandbox:checkout` — **blocked by provider permission failure**; no checkout session was created.
- Local listener smoke test using a synthetic signing secret on loopback port `41879` — **passed**; a signed fixture returned HTTP 200 with normalized event fields and `processed: false`, then the listener was stopped.
- `pnpm --filter @auray/api typecheck` — **passed**.
- `pnpm --filter @auray/api lint` — **passed**.
- `pnpm --filter @auray/api build` — **passed**.
- `pnpm --filter @auray/api test` — **32 passed, 1 failed**. The only failure is the existing PostgreSQL migration integration test, which asserts that `AURAY_TEST_DATABASE_URL` is configured. This checkout has no `.env.local` and that variable is absent. No database was created or modified.

## Local receiver usage

The local Bachs dashboard form is not needed for CLI forwarding. In one terminal, run `bachs listen --forward-to 127.0.0.1:4179/webhooks/bachs` after the CLI is configured with a sandbox key authorized for local testing. Keep the session signing secret local, set it as `BACHS_WEBHOOK_SECRET` in the ignored repository-root `.env.local`, then start `pnpm --filter @auray/api bachs:webhook:listen` in a second terminal. The receiver binds to loopback and never processes payment state. A synthetic CLI event can be triggered with `bachs trigger collection.succeeded`; this has not been run because no forwarding session is active.

## Follow-up required to complete sandbox verification

Update the sandbox API key to include `payments:write` (which also includes payment reads); add the needed sandbox webhook-read/local-testing access for CLI forwarding and `refunds:write` only if a refund test is to be attempted. Then rerun checkout, inquiry, same-key retry and signed event verification. Do not use production credentials. Until those provider permissions are available and the calls are executed, COD-386's authenticated checkout, inquiry, webhook-delivery, idempotency, and refund verification remains **incomplete**.
