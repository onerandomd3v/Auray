# COD-484 operations query interface

`OperationsAnalyticsService` is the additive service seam for the analytics module composition owner. Register it as a provider in the shared `AnalyticsModule`; do not add another controller or module.

- `getCurrentOperations(asOf?: Date)` returns `{ asOf, unfulfilled, processing, dispatched, delivered, returned, cancelled, pendingPayments, failedPayments, pendingRefunds, paymentReviewOrders }`, matching the contract's flat `operations` object.
- `getRecentOrders(limit?: number, asOf?: Date)` returns `{ asOf, data }`. `limit` defaults to 10 and accepts only integers from 1 through 10. Each row contains only `orderReference`, `createdAt`, `customerName`, `productTotalKobo`, `orderStatus`, `paymentStatus`, and `fulfilmentStatus`.
- Pass the parent request's shared `asOf` `Date` to both methods when composing responses. These methods do not take or apply a reporting period.
- The analytics controller should provide the contract's outer `{ data: ... }` wrapper. The current operations object belongs under overview `operations`; the recent result is the recent-orders response body.

The fulfilment queue and current counts import the same `fulfilmentEligibilityCtesSql` from `commerce/fulfilment-eligibility.sql.ts`. This shared CTE includes the existing order payment projection and refund restrictions. Payment display states in the recent-order projection use `adminOrderPaymentStateSql`; those states are not used to establish financial eligibility.
