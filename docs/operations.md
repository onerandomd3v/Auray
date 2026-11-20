# Deployment and recovery standard

## Target topology
One client-provided VPS with Docker Compose and Caddy serving independently deployable storefront, admin and API; PostgreSQL privately networked. Cloudflare proxies DNS and fronts the three application origins; R2 serves authorized product media. Never expose PostgreSQL or app internal ports publicly.

## Environments
Local dev, CI, and production. No permanent staging infrastructure required; use isolated integration tests and Bachs/SendByte sandbox. No production credentials in PRs or CI logs.

Required production configuration for the storefront: `NEXT_PUBLIC_SITE_URL` set to the public storefront origin. It is inlined at build time, so set it in the image build environment; without it, social preview URLs point at localhost.

## Releases
Build immutable tagged images, require green PR checks, review Drizzle migration SQL, take a verified backup before risky production migrations, deploy only affected services, and smoke-test storefront, admin auth, API health, Bachs and SendByte integration configuration. Never automatically deploy from unreviewed PR code.

## Backups
Daily encrypted PostgreSQL backups to storage separate from VPS; initial retention: seven daily and four weekly copies. Use the reviewed scripts and isolated restore procedure in [`infra/backup/README.md`](../infra/backup/README.md). Verify restore before launch and periodically; document RPO/RTO after infrastructure inspection. Back up media as required separately (R2 is storage, not by itself a backup strategy). Monitor backup failures, disk capacity, HTTP availability and reconciliation backlog.

## Incidents
- Webhook delivery failed during outage: reconcile pending Bachs attempts, idempotently apply verified receipts, never charge twice.
- Reservation timed out: check provider payment/checkout state before stock release; late money and unavailable stock go to review.
- Deployment rollback: roll back to previously working container image; DB schema migrations may need forward-fix or tested restore, not blind rollback.
- Admin account compromise: revoke sessions, rotate credentials/secrets, audit changes and investigate.

## Bachs reconciliation and ambiguous initiation recovery

Run the built operation script once per minute from the API container, for example `docker compose exec -T api node dist/admin-scripts/scripts/reconcile-bachs-payments.js --limit=50`. Keep one scheduler per environment; database leases and row locks also fence overlapping invocations and allow leases to recover after a worker crash. The command reports scanned, succeeded, held and closed counts, plus `ambiguousInitiations`. Alert when an initiation has no provider session for 10 minutes or longer, whenever reconciliation reports a held captured payment, and when normal pending/underpaid attempts repeatedly fail inquiry. Do not include API keys, webhook secrets, checkout URLs, guest tokens, customer data or raw provider payloads in alert output.

An ambiguous attempt has a persisted stable idempotency key, immutable request hash, account scope and dispatch timestamp. It retains its stock reservation while the provider outcome is unknown. For each reported order reference, inspect Bachs request logs using the stored request identity (never copy the key into general logs):

1. If Bachs created a session, verify its exact reference, NGN amount, account and checkout ID, then bind it with the session ID and the request-log/support evidence identifier:

   ```sh
   docker compose exec -T api node dist/admin-scripts/scripts/reconcile-bachs-payments.js --adopt-reference=AUR-ORDER --session-id=chk_... --evidence-ref=log_... --confirm-adopt
   ```

2. If the logs authoritatively confirm that the original request had no effect, retry the same persisted request and idempotency identity within 23 hours of dispatch. The command will refuse older requests, account-scope changes, existing sessions, active leases or unresolved signed webhook hints:

   ```sh
   docker compose exec -T api node dist/admin-scripts/scripts/reconcile-bachs-payments.js --retry-reference=AUR-ORDER --evidence-ref=log_... --confirm-no-effect
   ```

3. If Bachs confirms that no session or charge was created and no webhook remains unresolved, an operator may close the attempt with the evidence identifier. This cancels the unpaid order and releases its reservation transactionally:

   ```sh
   docker compose exec -T api node dist/admin-scripts/scripts/reconcile-bachs-payments.js --close-no-session-reference=AUR-ORDER --evidence-ref=log_... --confirm-no-session
   ```

Never retry or close an attempt when the provider evidence is incomplete or contradictory. Keep the reservation and escalate to Bachs support; do not create a replacement payment attempt or invent a new idempotency key. An order with a confirmed charge but no active stock reservation is recorded as `on_hold` with provider charge, amount paid, currency, fee attribution, payment method and refundability snapshot. Disable automatic fulfilment, preserve its audit history and route it for manual financial review. Refund execution remains under COD-408 and must use a fresh provider inquiry.

## SendByte outbox dispatch

The API inserts order notifications into PostgreSQL but does not start a background dispatcher. Production deployment must configure a host cron or systemd timer to run the built dispatcher in the API container every minute. For example, after replacing the placeholder with the deployment's actual API container name:

```cron
* * * * * docker exec <api-container> node dist/admin-scripts/scripts/dispatch-sendbyte-outbox.js --limit=50
```

Each invocation claims one bounded batch and exits. Database row locks and attempt fencing protect overlapping invocations; the lease allows recovery after a worker exits unexpectedly. Monitor the command's sent/retry/failed counts and alert on terminal failures. Transient provider errors are retried by subsequent scheduled runs; after correcting a terminal configuration/permission problem, run `docker exec <api-container> node dist/admin-scripts/scripts/dispatch-sendbyte-outbox.js --retry-failed` once to requeue those rows. The API runtime image intentionally has no pnpm or TypeScript runner.

Release inventory only when Bachs confirms the entire checkout is terminal and the associated charge is conclusively failed with zero funds collected, or the checkout is terminal with an explicit no-payment state. An individual failed collection on an open checkout is not terminal. Successful collection, amount/currency mismatch, or a success webhook conflicting with an expiry snapshot must remain recoverable and must never silently acknowledge the success evidence.
