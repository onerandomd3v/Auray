# Admin orders API

The owner dashboard reads orders through the authenticated same-origin admin BFF. NestJS authenticates the owner session on every request after verifying the BFF transport credential. Both layers return `Cache-Control: no-store` and `Referrer-Policy: no-referrer` for admin responses. The browser never receives the BFF key or API origin credentials.

## Owner contract

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/api/admin/orders` | Owner order list with page, page size, search, order status and product payment status filters. |
| `GET` | `/api/admin/orders/fulfilment-queue` | Owner paid-order queue with stage filters, stage counts and bounded pagination. |
| `GET` | `/api/admin/orders/:reference` | Owner-only detail with immutable item snapshots, guest contact/address, order states, accepted policy version and safe audit history. |
| `POST` | `/v1/admin/orders/{reference}/guest-access/reissue` | Reserved API operation. The admin BFF has no route for it, and the API fails closed with `503 GUEST_ORDER_RECOVERY_DISABLED` until support verification and secure handoff policies receive owner approval. |

The BFF forwards to `GET /v1/admin/orders` and `GET /v1/admin/orders/:reference`. It sends the opaque owner session and private BFF transport key only server-to-server. The API revalidates the session for every read.

List query parameters are `page` (default 1, range 1 to 1,000,000), `pageSize` (default 3, range 1 to 100), `q` (up to 120 characters; reference, customer name or email), `orderStatus` (`pending`, `confirmed`, `completed`, `on_hold`, `cancelled`) and `productPaymentStatus` (`pending`, `paid`, `partially_refunded`, `refund_pending`, `refunded`, `failed`, `cancelled`, `disputed`, `underpaid`, `on_hold`). Unknown and duplicate parameters are rejected. Search and filters use bound SQL parameters.

The list response contains only order reference/date, product total, customer name/email, optional WhatsApp number for the row contact action, and independent order, product-payment, fulfilment and delivery-payment states. It omits phone, address, item detail and provider data. Detail returns owner-only contact fields (including the explicitly supplied WhatsApp number), optional plain-text order note, address and immutable product snapshots. Historical records retain null WhatsApp/note values; phone is never treated as a WhatsApp number. Audit history is projected to fixed event summaries; raw audit JSON, webhook payloads and provider references are never returned.

## Fulfilment queue

`GET /api/admin/orders/fulfilment-queue?status=unfulfilled&page=1&pageSize=20` is a separate owner-authenticated projection for the Admin Fulfilment workspace and forwards to `/v1/admin/orders/fulfilment-queue`. `status` accepts `unfulfilled`, `processing`, `dispatched`, `delivered`, or `returned`; page size is bounded to 100. The response includes paginated order summaries, a total for the selected stage, and counts for every stage, all evaluated from the same eligibility predicate in one database statement. Rows are ordered by creation time and reference descending. Each row contains order-scoped customer name/email/WhatsApp, reference/date, product total, item quantity, locality and independent product-payment, fulfilment and delivery-payment states.

Actionable unfulfilled, processing and dispatched orders require `order_status=paid` and the authoritative payment projection to equal `paid`; checkout creation, unverified provider results, disputes, holds, failed/underpaid payments and refund states do not enter these stages. Delivered/returned history can retain partially refunded, refund-pending or refunded orders because the existing lifecycle allows recording a return after delivery. The queue is read-only: delivery quotes, manual delivery-payment observations and fulfilment transitions remain on the existing order detail route.

The queue query first evaluates payment/fulfilment eligibility and all five stage counts, then applies deterministic `(created_at DESC, id DESC)` pagination. It reads item quantities only for the selected page and returns a narrow contact/locality projection; it does not materialize full order items or addresses for every eligible order. Counts and page rows share one PostgreSQL statement snapshot. Aggregated timestamps are explicitly formatted as UTC ISO strings and normalized by the API mapper before returning the existing `createdAt` wire format.

WhatsApp actions use a `wa.me` click-to-chat link with an encoded, status-aware order message. Only an order with verified paid product value and an eligible `confirmed` order state that is still `unfulfilled` or `processing` gets the delivery-arrangement message. A paid dispatched order gets a dispatched-status message; delivered, returned, refunded, disputed, cancelled, on-hold and other states get neutral wording. Pending-payment assistance is used only while both order and payment are pending. The link opens WhatsApp for the owner to review and manually send; the application does not send messages or call a messaging API. The URL contains no address, order note or guest receipt credential.

Payment status is derived from authoritative payment-attempt and successful refund records. A redirect never sets `paid`. A succeeded capture with a confirmed full refund is `refunded`; a confirmed partial amount is `partially_refunded`; an active refund request is `refund_pending`. Disputed, underpaid and on-hold states remain distinct. Delivery payment is derived separately from events attached to the latest quoted or accepted delivery quote and never affects product payment. Only events with that exact quote ID apply; records on older or superseded quotes do not carry forward. The fulfilment response's `latestDeliveryQuote` is the newest historical quote and may differ from the active quote used for payment status if it is declined. Before an order has any quote history, a manually recorded unlinked event is shown as its order-local delivery status. Once quote history exists, unlinked events are historical only and do not apply to a quote; new unlinked events are rejected. A paid observation on the unlinked scope or a superseded quote cannot later be marked refunded; under the current fail-closed rule, refund observations require an accepted quote. If quote history has no quoted or accepted quote, the order shows `not_quoted`.

## Guest-detail correction

No owner-authorized guest-detail correction endpoint exists. The UI keeps that action disabled and states the dependency. The guest read endpoint cannot be reused: its bearer token is private, read-only guest authorization and its projection intentionally omits customer contact/address. A future correction contract must define field validation, explicit owner authorization, an audit reason and immutable payment, amount, item-snapshot and policy-acceptance invariants before the UI enables it.

Guest-order link recovery follows the same fail-closed boundary. The order page displays a disabled recovery action and the API route is unavailable through the BFF. The proposed support-case verification and handoff procedures are documented in [guest order lifecycle](../features/guest-order-lifecycle.md); neither is active until explicitly approved by the project owner.

These read routes do not mutate orders, refunds or fulfilment. Refund mutations use separately authorized owner routes; fulfilment and off-platform delivery mutations are documented in [fulfilment API](fulfilment-api.md).
