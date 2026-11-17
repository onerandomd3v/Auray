# COD-386 Bachs sandbox verification

**Result: Bachs sandbox checkout, status inquiry, same-key retry, signed CLI event forwarding, card settlement, and simulated refund passed.** Bachs reports the refund as successful for the full NGN 102.00. This report separates actual sandbox requests from local deterministic fixtures. No production payment, order, inventory, or customer data was accessed.

## Environment checked

On 17 November 2026, the sandbox key was present in `apps/api/.env.local`. Its value was never printed or recorded. The checkout verifier and listener now load that API-local file first, then fall back to the repository-root `.env.local`. Sanitized CLI identity output confirmed the sandbox API environment. Browser pairing for the intended account remained denied, but the CLI accepted the sandbox API key from the environment and started a temporary local-forwarding session. Its session signing secret was held in process memory only and was not printed or saved.

The first checkout attempt used NGN 10.00 and Bachs returned HTTP 400 `VALIDATION_ERROR`; the sanitized detail identified the NGN 100.00 minimum. The verifier was raised to NGN 100.00. One subsequent request ended with a normalized ambiguous result and no response session ID; it was not treated as settled or successful. A later invocation with a recorded stable verification identity succeeded. No personal data, live credentials, or signing secrets were used.

## Verification results

| Check | Result | Evidence |
| --- | --- | --- |
| Sandbox API key environment/authentication | **Passed** | Sandbox-prefixed key loaded from `apps/api/.env.local`; sanitized CLI identity confirmed sandbox. No key value was logged. |
| NGN 10.00 checkout attempt | **Failed validation as expected for below-minimum amount** | Bachs returned HTTP 400 `VALIDATION_ERROR`; sanitized provider detail was `amount must be at least 100.00 NGN`. No session was returned for this attempt. |
| NGN 100.00 checkout initiation against Bachs | **Passed** | Existing adapter created session `chk_kDoOHX59BjkdPy2K`, hosted URL host `sandbox-checkout.bachs.io`, expiry `2026-11-17T08:05:16.375Z`, initial status `open`. Full URL was not recorded. |
| Status inquiry against Bachs | **Passed** | Adapter inquiry returned the same provider session ID and normalized status `pending`; payment was not settled. |
| Retry same initiation key against Bachs | **Passed** | In the successful verifier run, the identical request and idempotency key returned the same checkout session (`retry_same_session=true`). Verification identity: `cod386-20261117-refund01`. |
| Earlier ambiguous checkout request | **Incomplete / outcome unknown** | A request returned normalized `ProviderError kind=ambiguous` without an HTTP status or provider session ID, and the random verification identity was not recorded at that time. It could not be retried under the same key. That specific attempt remains unreconciled; the later card-only session is separate and verified. |
| Card-only sandbox checkout | **Passed** | Added optional NGN payment-method selection to the adapter and created card-only session `chk_nuRuikxYUGa5Oo6o`, verification identity `cod386-card-20261117a`. Bachs returned an HTTPS sandbox checkout, same-session retry, and matching pending inquiry. The session requested only `NGN_CARD`. |
| Card payment settlement | **Passed** | Bachs inquiry returned session `completed`, `payment_status=succeeded`, amount `NGN 100.00`, charge `ch_39124ab152c442cf9ac0abddec055847`. Payment lookup returned `succeeded`, `is_refundable=true`, amount `NGN 102.00`; the Bachs receipt showed Card and the ₦2.00 processing fee. |
| Simulated sandbox refund | **Passed** | Created full refund `rfnd_sNPEQk54fXIT9XJ1` with sandbox `simulated_outcome=success`. Bachs first returned `processing`, then its status inquiry returned `success` with `refunded_amount=102.00`. No duplicate refund request was sent. |
| Local isolated webhook receiver | **Passed with synthetic fixtures** | `pnpm --filter @auray/api bachs:webhook:listen` starts a receiver at `http://127.0.0.1:4179/webhooks/bachs`, bound only to `127.0.0.1`. It verifies the raw body with the existing Bachs adapter, returns normalized event metadata, and explicitly reports `processed: false`; it has no database/order/inventory dependency. Oversized chunked request coverage confirms the client receives HTTP 413 after the request body is drained. |
| Bachs CLI browser pairing | **Blocked / denied** | The browser pairing attempt returned `the request was denied`; the local CLI remains unpaired. The environment API key was sufficient to start forwarding. |
| Bachs CLI local webhook forwarding | **Passed** | `bachs listen --forward-to 127.0.0.1:4179/webhooks/bachs --events collection.succeeded` started and was stopped after the test. The generated session secret was passed directly to the loopback receiver process and never printed or stored. |
| Signed sandbox webhook delivery | **Passed** | `bachs trigger collection.succeeded` delivered a signed sandbox test event; the CLI reported HTTP 200 from the local receiver. The receiver's handler verifies the raw body and returns `processed: false`, so this event did not change payment state. |
| Raw-body signature acceptance and rejection | **Passed locally with synthetic HMAC fixtures** | Focused tests verify valid raw bytes, modified bytes, invalid signatures, stale timestamps, and acceptance when a matching signature appears after another `v1` signature. These are local verifier tests, not Bachs delivery evidence. |
| Duplicate event identity and normalization | **Passed locally with synthetic payloads** | Repeated event payloads preserve the same provider event ID; success, underpayment, expiry, and cancellation normalization are covered. The adapter returns the identifier for the payment workflow to deduplicate; it does not itself persist/deduplicate events. |
| Sandbox host and production order/inventory separation | **Passed at adapter boundary** | Authenticated requests used the sandbox host. The loopback receiver has no database/order/inventory dependency and explicitly reports `processed: false`. No production order or inventory was accessed. |
| Simulated card payment | **Passed** | User completed the card-only sandbox checkout. Bachs API confirms the session and charge succeeded; the screenshot confirms the hosted checkout payment method was Card. No card number or security code was recorded. |
| Refund initiation and status inquiry | **Passed** | Bachs accepted the sandbox refund request and status inquiry reached `success`, refunding NGN 102.00. |
| Sanitized provider request/response evidence | **Partial, recorded here** | Recorded HTTP 400 validation and NGN minimum, successful session ID/URL host/expiry/status, same-session retry, inquiry status, and signed-event HTTP 200. No API key, hosted URL token, customer email, or signing secret was recorded. |

## Locally executed checks

The expanded `apps/api/test/provider-adapters.test.ts` suite covers default sandbox routing, NGN decimal conversion, stable initiation key propagation, inquiry normalization, webhook signatures, stale timestamp rejection, duplicate event identifiers, refund restrictions, and safe provider errors. The isolated receiver tests cover valid signatures, invalid and stale signatures, malformed JSON, unrelated routes, and repeated event IDs without processing. These tests do not claim real merchant-account behavior.

Executed locally on the verification branch:

- `pnpm --filter @auray/api exec tsx --test test/provider-adapters.test.ts` — **passed, 12/12** after adding NGN card-only checkout coverage and preserving provider-returned inquiry IDs.
- `pnpm --filter @auray/api exec tsx --test test/local-bachs-webhook-server.test.ts test/provider-adapters.test.ts` — **passed, 14/14** after the review fix. This includes oversized chunked-body HTTP 413 delivery and explicit `evt_1` assertions for both normalized deliveries; the stale-timestamp test signs the stale timestamp itself.
- `pnpm --filter @auray/api bachs:sandbox:checkout` — **passed** for NGN 100.00 with verification identity `cod386-20261117-refund01`; returned a hosted session, same-session retry, and matching status inquiry. An earlier NGN 10.00 request failed validation because it was below Bachs' minimum.
- `bachs listen ...` plus `bachs trigger collection.succeeded` — **passed**; signed synthetic sandbox event returned HTTP 200 from the isolated receiver, then both processes were stopped.
- Local listener smoke test using a synthetic signing secret on loopback port `41879` — **passed**; a signed fixture returned HTTP 200 with normalized event fields and `processed: false`, then the listener was stopped.
- `pnpm --filter @auray/api typecheck` — **passed**.
- `pnpm --filter @auray/api lint` — **passed**.
- `pnpm --filter @auray/api build` — **passed**.
- `pnpm --filter @auray/api test` — **32 passed, 1 failed** in the earlier pre-sandbox-key environment. The failed PostgreSQL migration integration test asserted that `AURAY_TEST_DATABASE_URL` was not configured in that test process. It was not rerun after the API-local env file was supplied because its database target has not been verified as test-only. No database was created or modified.

## Local receiver usage

The local Bachs dashboard form is not needed for CLI forwarding. Run `bachs listen --forward-to 127.0.0.1:4179/webhooks/bachs --events collection.succeeded` with the sandbox CLI environment key, then start `pnpm --filter @auray/api bachs:webhook:listen` with `BACHS_WEBHOOK_SECRET` set to that session's signing secret. The receiver binds to loopback, verifies the existing adapter's raw-body signature, and never processes payment state. The CLI forwarding smoke event has passed.

## Follow-up required to complete sandbox verification

COD-386's authenticated checkout, inquiry, provider idempotency, signed event-forwarding, card settlement, and full simulated refund are complete. Bachs reports refund `rfnd_sNPEQk54fXIT9XJ1` as successful for NGN 102.00. The separate earlier checkout attempt with an ambiguous outcome remains unreconciled, but no payment or refund was associated with that unknown attempt. Do not use production credentials.
