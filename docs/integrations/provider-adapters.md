# Provider adapters

`apps/api/src/providers/contracts.ts` defines the `PaymentGateway`, `EmailSender`, and `ObjectStorage` interfaces. Provider-specific SDK details, status mapping, signatures and error classification stay in their adapters. Errors expose only a provider name, safe failure category and retryability; never log credentials, response bodies, customer data, tokens or checkout URLs.

## Configuration

See the [environment configuration guide](../env-guide.md) for the complete variable reference and provider account setup checklist.

Provider settings are read by the API process. Local API startup remains possible without provider credentials, but an operation that needs an unconfigured provider fails with a sanitized configuration error. Bachs defaults to sandbox; production requires explicit `BACHS_ENVIRONMENT=production`.

- **Bachs:** `BACHS_API_KEY`, `BACHS_WEBHOOK_SECRET`, `BACHS_ENVIRONMENT` (`sandbox` or `production`).
- **SendByte:** `SENDBYTE_API_KEY`, `SENDBYTE_WEBHOOK_SECRET`, verified sender `SENDBYTE_FROM`.
- **Owner paid-order notices:** the recipient is read from the authoritative singleton owner account (`admin_users.id = 1`); `ADMIN_AUTH_ORIGIN` supplies the base URL for its authenticated `/orders/{reference}` detail link. Customer support email is not used as the recipient. No additional environment variable is introduced. The production API requires an exact HTTPS admin origin, and the production outbox dispatcher must use the same value. If a dispatcher has a missing or invalid origin, owner messages are marked failed with `admin_origin_invalid` and are not sent without a link; after correcting configuration, an operator can requeue terminal failures with the existing `--retry-failed` option.
- **R2:** `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`.

Keep credentials in the server environment. Never copy production credentials into local or test environments.

## Payment boundary

The commerce service persists checkout and payment state; the Bachs adapter performs provider requests, verifies raw-body V2 HMAC signatures and timestamps, and normalizes provider outcomes. Payment initiation uses the stored order amount in integer NGN kobo, a stable idempotency identity and allowlisted return URLs. A timeout is ambiguous: retain the reservation and reconcile the existing request before retrying. Signed webhooks are durable hints; inquiry and exact reference, amount and currency matching determine payment state. Provider calls do not run inside PostgreSQL transactions. Refunds are initiated only by authorized owner operations and remain distinct from the original charge until provider outcome is confirmed. See [guest order lifecycle](../features/guest-order-lifecycle.md), [public commerce API](../api/public-commerce-api.md), and [operations](../operations/deployment-and-recovery.md).

## Email and media boundaries

SendByte signatures are verified from original request bytes. The `webhook-id` header supplies delivery-event identity because the payload has no root event ID. Email messages are enqueued transactionally in PostgreSQL and dispatched by a scheduled one-shot command; dispatch scheduling and recovery are described in [operations](../operations/deployment-and-recovery.md). A provider accepting a message is not proof that it reached an inbox.

R2 uses the AWS S3 SDK with region `auto` and a configured HTTPS endpoint. Product uploads are authorized by the API and validated from decoded file content before storage; only controlled public media URLs are returned. Storage credentials never reach the browser.

## Verification boundary

Automated tests verify adapter behavior with controlled inputs; they do not establish external account or production behavior. Bachs NGN card refunds are asynchronous. `refund.paid` reports that Bachs sent the return, while a card issuer may take 5–7 working days to show it. Confirmed NGN card refunds return the requested amount with `refund_fee_amount` zero under the provider's documented contract. New Auray intents explicitly send `fee_bearer=org`; the API requires exact amount, currency, charge identity and zero-fee evidence before recording success. Historical attempts keep their persisted bearer and provider identity. Production merchant permissions, refund eligibility and webhook reachability still require verification against the configured account and deployed origin. Also verify Bachs expiry and settlement behavior, enabled currencies; verify SendByte sender-domain DNS and webhook delivery; and verify R2 media access through the deployed origin.
