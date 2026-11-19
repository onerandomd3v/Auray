# Provider adapter contracts (COD-386)

`apps/api/src/providers/contracts.ts` defines the replaceable `PaymentGateway`, `EmailSender`, and `ObjectStorage` contracts. Provider errors expose only a provider name, failure category, and retryability; SDK response bodies, credentials, and personal data are deliberately omitted.

## Configuration

The API reads optional provider settings from the server environment. Local startup remains safe when credentials are absent; an attempted operation then throws a sanitized configuration error. Bachs defaults to sandbox; production requires the explicit `BACHS_ENVIRONMENT=production` setting. Never copy production credentials into test or local environments.

- Bachs: `BACHS_API_KEY`, `BACHS_WEBHOOK_SECRET`, `BACHS_ENVIRONMENT` (`sandbox` or `production`).
- SendByte: `SENDBYTE_API_KEY`, `SENDBYTE_WEBHOOK_SECRET`, and the verified sender `SENDBYTE_FROM`.
- R2: `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`.

`@sendbyte/node` verifies SendByte webhook signatures from the original bytes. Pass the `webhook-id` request header as the optional delivery ID to `EmailSender.normalizeDeliveryEvent`; SendByte's payload does not provide a root event ID. Bachs verifies the V2 HMAC signature and timestamp from the original bytes, supporting multiple `v1` signatures during secret rotation. R2 uses the AWS S3 SDK with region `auto` and a configured HTTPS endpoint. All credentials remain in the API process.

## COD-396 payment initiation contract

COD-396 owns the payment business state machine and must call the adapter under these rules:

1. Load the existing unpaid guest order and compare current price and stock eligibility against the immutable order snapshots.
2. Atomically reserve variant stock before provider initiation. COD-395 order creation does not reserve stock; do not move this responsibility there.
3. Persist one stable initiation identity, derived from the existing payment attempt. Replays must use that same identity and adapter idempotency key.
4. Call `PaymentGateway.initiateCheckout` outside the database transaction. Pass only the authoritative order reference, integer `amountKobo`, `NGN`, guest email, stable key, and allowlisted return URLs. The adapter converts kobo to an exact decimal string without floating point.
5. A timeout/network error is `ambiguous`, not proof of failure. Keep the reservation and initiation identity; reconcile by querying the known provider session or stable reference before retrying. Never create a second session just because the response was lost.
6. Verify the raw-body signature, deduplicate event IDs, and reconcile signed events with provider status inquiry. Redirect completion is never payment proof.
7. Consume stock only after authoritative success matches the stored attempt, order reference, NGN currency, and exact amount. Release only after conclusive provider failure/expiry and reconciliation finds no successful collection.

The adapter does not reserve/consume/release stock or mutate commerce records. Refund calls are available in the foundation, but authorized admin permissions, refund state transitions, audit persistence and NGN bank-transfer restrictions belong to COD-408. Media authorization, upload endpoints and image management remain COD-391.

## COD-409 transactional email outbox

Checkout, verified payment confirmation, and payment order-status changes enqueue notifications in the same PostgreSQL transaction as their business state changes. The dispatcher is a one-shot command, not an always-running worker: deployment must run it on a recurring schedule or pending messages will not be delivered and transient failures will not be retried automatically. On the VPS, configure a host cron/systemd timer to invoke the built dispatcher in the API container once per minute, for example `docker exec <api-container> pnpm --filter @auray/api sendbyte:outbox:dispatch:built -- --limit=50` (replace `<api-container>` with the deployment's API container name). The source-development command is `pnpm --filter @auray/api sendbyte:outbox:dispatch`; `-- --limit=50` changes the batch size. Expired worker leases are reclaimed, provider outages return to the pending queue with bounded exponential backoff, and retries reuse the outbox idempotency key. Non-retryable configuration or permission failures move to `failed` for operator review; after correcting the configuration, run `pnpm --filter @auray/api sendbyte:outbox:dispatch:built -- --retry-failed` to requeue them. Configure the API route `POST /v1/webhooks/sendbyte` as the SendByte delivery webhook; it verifies the raw request body and persists deduplicated delivery events against the provider message ID. A verified event arriving before the provider message ID is persisted receives a retryable response. Delivery states are tracked separately from provider acceptance (`sent`), and terminal delivery states are not overwritten by later deferred events.

## Provider evidence boundary

Current provider docs and the COD-386 Linear research comment document sandbox checkout, webhook signing, refunds, SendByte sandbox/idempotency and R2 S3 compatibility. Unit tests with mocks establish only local adapter behavior. No account API call, sandbox payment/refund/email, webhook delivery to Auray, or R2 object operation is claimed unless executed separately with configured sandbox credentials.
