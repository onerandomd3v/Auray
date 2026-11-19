# COD-409 SendByte sandbox verification

**Run date:** 2026-11-19  
**Environment:** SendByte test key, isolated PostgreSQL 18 `auray_test` Docker container, temporary Cloudflare Quick Tunnel, synthetic `.invalid` recipient. No live email was sent.

## Results

- Applied the checked-in migrations to a fresh local database.
- Inserted a synthetic `guest_order.created` outbox row and dispatched it through the production dispatcher and existing SendByte adapter: one row was sent and recorded with a provider message ID.
- Requeued the same row and dispatched again with its unchanged outbox idempotency key: the attempt count advanced to 3, the send succeeded, and SendByte returned the same provider message ID.
- Registered a temporary sandbox webhook endpoint for `email.delivered` and directed it to the API's `/v1/webhooks/sendbyte` route through the temporary tunnel. The verified callback matched the provider message ID, set `delivery_status=delivered`, and created exactly one `email_delivery_events` row.
- The configured sandbox key had one pre-existing enabled endpoint. It was left unchanged; this verification used a separate endpoint.
- The temporary endpoint, tunnel, API process, and test database were removed after verification.

The `.invalid` recipient and SendByte test key ensure provider-side delivery is simulated only. This verifies the provider response and signed webhook delivery lifecycle; it does not verify inbox placement or DNS/sender-domain reputation. SendByte documents sandbox webhook signing and simulated delivery in its [sandbox guide](https://docs.sendbyte.africa/sandbox).
