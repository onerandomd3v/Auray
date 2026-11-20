# Owner fulfilment and off-platform delivery API (COD-403)

All routes below are available through the admin same-origin BFF under `/api/admin/orders/{orderReference}` and forward to the versioned Nest API paths shown below. They require the authenticated owner session. BFF writes require same-origin `Origin` and matching CSRF cookie/header; Nest also verifies BFF transport credentials, owner session and CSRF/origin. Responses are `Cache-Control: no-store`. The order reference is validated and does not grant customer access.

## Fulfilment

| Method and API path | Purpose |
| --- | --- |
| `GET /v1/admin/orders/{orderReference}/fulfilment` | Current order, verified product-payment status, fulfilment state, latest quote/payment observation, and version. |
| `PATCH /v1/admin/orders/{orderReference}/fulfilment` | Set the next allowed fulfilment state. Body: `{"status":"processing","expectedVersion":"2026-11-19T10:00:00.000Z"}`. `expectedVersion` is optional optimistic concurrency protection. |
| `GET /v1/admin/orders/{orderReference}/fulfilment/history` | Up to 100 newest audit events associated with the order and its delivery records. |

Allowed transitions are `unfulfilled → processing → dispatched → delivered → returned`. Each step is explicit; there is no skip, backward transition, or repeated side effect. All transitions require `orders.order_status = paid` and the latest Bachs payment attempt to be `succeeded`. Outbound fulfilment is blocked while a refund is requested, pending, ambiguous, or succeeded. The final `delivered → returned` recording remains available for a paid order with a refund record. Held/cancelled orders and unverified payments are rejected. The API returns `409 ORDER_VERSION_CONFLICT` with `currentVersion` when the supplied version is stale; fetch current fulfilment information before retrying.

## Off-platform delivery quotes

| Method and API path | Purpose |
| --- | --- |
| `GET /v1/admin/orders/{orderReference}/delivery-quotes` | Quote history, newest first. |
| `POST /v1/admin/orders/{orderReference}/delivery-quotes` | Create a quote. Body: `{"amountKobo":250000,"notes":"Courier delivery"}`. Currency is always NGN; amount is a positive integer kobo value. A new quote supersedes a prior still-open quote; prior records are retained. |
| `PUT /v1/admin/orders/{orderReference}/delivery-quotes/{quoteId}/status` | Set a quoted record to `accepted`, `declined`, or `superseded`. Body: `{"status":"accepted"}`. An accepted quote can later be superseded by accepting a replacement. |

## Manual delivery-payment observations

| Method and API path | Purpose |
| --- | --- |
| `POST /v1/admin/orders/{orderReference}/delivery-payment-events` | Append a manually observed status. Body: `{"quoteId":"<uuid>","status":"paid","notes":"Cash received"}`. `quoteId` and `notes` are optional. |

Statuses are `unpaid`, `paid`, `waived`, and `refunded`. Transitions are scoped to the exact `quoteId` (including a separate null-quote scope): initial → unpaid/paid/waived, unpaid → paid/waived, and paid → refunded. Every new quote-linked observation must target the current active quote: the newest quote with status `quoted` or `accepted`, ordered by `quoted_at DESC, id DESC`. A valid order-owned historical, declined, superseded or otherwise inactive quote remains readable but cannot receive a new observation; the API returns `409 DELIVERY_PAYMENT_QUOTE_NOT_CURRENT`. Paid/refunded observations additionally require the current quote to be accepted; otherwise the API returns `409 DELIVERY_QUOTE_NOT_ACCEPTED`. A quote belonging to another order continues to return `422 DELIVERY_QUOTE_ORDER_MISMATCH`. Events on an earlier quote never carry forward to a replacement quote. A null `quoteId` is writable only before the order has any delivery-quote history; after quote history exists, the API rejects an unlinked event with `409 DELIVERY_PAYMENT_QUOTE_REQUIRED`. An order with no quote history can display its unlinked record. Once quote history exists, reads use only the current active quote's events, or show no current payment observation when no quote is active. `latestDeliveryQuote` is the newest historical quote and can be declined or superseded while a different quote remains the active payment scope. To fail closed, a paid observation tied to a superseded quote, or to the initial unlinked scope, cannot later be amended to `refunded`; only a currently accepted quote can receive a new paid/refunded observation. Duplicate identical submissions in the same scope return the existing event without adding another event, after current-quote validation. This is owner-entered information, never a gateway confirmation.

## Response and failures

Successful single-record routes wrap the record in `{ "data": ... }`; history lists return `{ "data": [...] }`. Amounts are represented as integer `amountKobo` plus `currency: "NGN"`. Mutations write the state change and `audit_events` row in one PostgreSQL transaction. Quote history remains in `delivery_quotes`; manual payment history is append-only in `delivery_payment_events`; fulfilment changes are represented in the order row and audit ledger.

The fulfilment read's `latestDeliveryPayment` includes `id`, `status`, `quoteId`, `notes`, `recordedBy`, and `recordedAt` for the applicable scope, or `null` when that scope has no event. Its quote and event projections are read from the same PostgreSQL statement.

Example fulfilment response:

```json
{
  "data": {
    "orderReference": "AUR-ABC123",
    "orderStatus": "paid",
    "fulfilmentStatus": "processing",
    "productPaymentStatus": "succeeded",
    "productTotal": { "amountKobo": 2500000, "currency": "NGN" },
    "latestDeliveryQuote": null,
    "latestDeliveryPayment": null,
    "version": "2026-11-19T10:00:00.123456Z"
  }
}
```

Example delivery-payment event response:

```json
{
  "data": {
    "id": "4d3077c8-4170-4991-9d9c-42e64f32dc1f",
    "status": "paid",
    "recordedAt": "2026-11-19T10:05:00.000Z",
    "unchanged": false
  }
}
```

Example history event:

```json
{
  "id": "4d3077c8-4170-4991-9d9c-42e64f32dc1f",
  "actorAdminId": 1,
  "action": "order.fulfilment.processing",
  "entityType": "order",
  "details": { "orderReference": "AUR-ABC123", "previousStatus": "unfulfilled", "newStatus": "processing" },
  "occurredAt": "2026-11-19T10:01:00.000Z"
}
```

Clients should show loading, retryable service failure, not-found, validation, and conflict states. Main conflict codes are `FULFILMENT_TRANSITION_INVALID`, `ORDER_PAYMENT_NOT_VERIFIED`, `ORDER_REFUND_BLOCKS_FULFILMENT`, `ORDER_VERSION_CONFLICT`, `DELIVERY_QUOTE_TRANSITION_INVALID`, `DELIVERY_QUOTE_NOT_ACCEPTED`, `DELIVERY_QUOTE_ORDER_MISMATCH`, `DELIVERY_PAYMENT_QUOTE_NOT_CURRENT`, `DELIVERY_PAYMENT_QUOTE_REQUIRED`, and `DELIVERY_PAYMENT_TRANSITION_INVALID`. Invalid request fields return `422 VALIDATION_FAILED`; malformed BFF inputs return 400; unauthenticated/unauthorized requests return 401/403.

Delivery quotes and events never change `product_total_kobo`, payment attempts, Bachs requests, or product refund state. There is no customer-facing delivery collection endpoint.
