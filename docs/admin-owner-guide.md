# Auray Admin owner guide

This guide describes owner screens available on the current reviewed application build. This guide does not replace deployment instructions or prove that a production deployment is ready. Ask the Auray technical contact for the approved admin URL and initial sign-in setup. Never send a password, MFA code, recovery code, or browser cookie over chat or email.

## Sign in safely

1. Open the admin URL supplied by Auray and check that the browser shows the expected HTTPS domain.
2. Sign in with the owner account. For first-time setup or authenticator recovery, open Google Authenticator or another compatible authenticator app and scan the QR code. If scanning is unavailable, choose manual setup in the app and enter the displayed setup key; **Copy setup key** can copy it to the clipboard. Keep the QR code and setup key private, since either can enroll an authenticator for the account. Enter the six-digit code from the app to finish. Save recovery codes offline in a private location; each code is single-use.
3. If the session expires, sign in again. Do not retry a sensitive action repeatedly if its outcome is unclear; first refresh the relevant record and check its current status.
4. Use **Sign out** when finished, especially on a shared device. Do not use a public or shared computer for owner work.

## Daily work

### Business Overview Dashboard

The Business Overview is the Admin home at `/`. It has no Add product shortcut. The date control offers Today, This week, This month, Last 7 days, Last 30 days, and Choose dates. Custom dates are inclusive Lagos calendar dates. Period selection affects overview metrics, trends, and product rankings; current orders, stock alerts, and recent orders remain independent of the selected period.

- **Net product revenue** is eligible gross product sales minus confirmed refunds. Delivery charges are excluded. Click the card body to open its figures and calculation.
- **Orders paid** counts orders with eligible confirmed payment evidence. **Purchasing customers** counts distinct linked customer profiles. **Gross average order value** uses gross product sales divided by orders paid before refunds and is unavailable when there are no paid orders. Click each card body for its related figures. The information icons provide short metric definitions.
- Revenue and order charts have a selectable interval. The adjacent table icon opens exact interval figures. Zero-activity periods display zero values. Details follow the selected reporting period.
- Customer metrics show **Unavailable** while `CUSTOMERS_READS_ENABLED` is not exactly `true`. That state is different from zero customers. Enable reads only after the customer-association reconciliation described in [Customer management](customer-management.md). First-time and returning customers classify linked profiles by their first eligible paid order. Orders without a linked profile are shown separately in the Orders paid details.
- Product ranking can be changed between **Gross sales** and **Purchased units**. It uses saved order-item snapshots and does not estimate item-level refunds or returned quantities.
- **Current orders** shows current awaiting-processing, processing, dispatched, payment-review, payment-attention, refund, and outcome counts, with shortcuts to Orders, Refunds, and Fulfilment. These operational counts are not limited by the selected date range.
- **Inventory alerts** uses available stock, calculated as on-hand less reserved units. The global low-stock warning threshold is editable under Settings and defaults to 5. **Recent orders** is also independent of the date range. Both sections have their own loading, empty, and retry states.

See [Admin analytics contract](admin-analytics.md) for financial eligibility, period boundaries, exact endpoint contracts, and known reporting limitations.

### Catalogue and stock

- Use **Products** to search, filter, create drafts and update supported product details or visibility.
- Use **Categories** to create or edit category names, ordering and parent relationships.
- Open a product to manage its variants, price and stock. Review the displayed authoritative stock value before saving a stock change. A conflict means another update occurred; reload and review before trying again.
- Use the media controls to add supported JPEG, PNG or WebP images, set useful alternative text and remove an image after checking the confirmation details.
- Development preview data is temporary. A successful save in a development environment does not persist to the live store.

### Orders and customer contact details

- Use **Orders** to search/filter the order list and open an order reference for its saved order snapshot.
- Treat payment and fulfilment as separate statuses. The API owns both; do not infer payment from delivery status or a customer message.
- New checkout records include a WhatsApp number and may include an order note. Historical orders may not have either field. Use **Contact via WhatsApp** to open a prefilled message for review; you must choose whether to send it in WhatsApp. Auray does not send WhatsApp messages automatically.
- The current owner order contract does not expose guest contact correction. If the contact information needs correction, use the approved customer support process and do not expect the admin page to change it.

### Customers

- Use **Customers** to search internal guest-order records by profile name or contact information and review order counts, confirmed-purchase classification, dates, and net product spend. These records are operational groupings and do not verify someone's identity.
- Net product spend excludes delivery charges and uses confirmed payment/refund evidence. Historical chargeback accounting has documented limitations. Purchase counts and spend come from the owner API, not the orders visible on the current page.
- Profile email, phone, and WhatsApp are the values saved when that profile was created. An order history row shows that order's own contact snapshots. Use its WhatsApp number for communication about that order. If it is missing, the profile number is not substituted. The profile WhatsApp action is for general contact.
- Correct an association only after selecting the order, destination (or separate-profile option), and a supported reason. Confirm the operation. It changes the order's associated profile, not order contacts, payment/refund evidence, delivery records, or fulfilment. If the association changed while the page was open, review the refreshed record before deciding whether another correction is needed.
- If the page says customer records are not ready, reconciliation and the controlled read enablement have not completed. Do not treat this as an empty customer list.

### Fulfilment

- Use **Fulfilment** to review verified paid orders by awaiting processing, processing, dispatched, delivered and returned stages. Counts and pages come from the owner API; if a payment is disputed, held, underpaid or being refunded, it is not shown as actionable work.
- Open an order reference to create or update delivery quotes, record off-site delivery payment observations, and advance fulfilment through the existing controls. Delivery charges are agreed and collected outside the website.
- WhatsApp links open a status-aware draft for manual review. No message is sent automatically; completed, returned and otherwise ineligible orders do not receive a delivery-arrangement draft.

### Business settings

- Use **Settings** to edit the customer-facing business name, support email, support phone, WhatsApp URL and address.
- The support email is a contact shown to customers. It does not change transactional email sender configuration.
- If a save reports a version conflict, choose **Reload latest values**, review the new values, then reapply only the changes still needed.
- Optional contact fields can be left empty. WhatsApp must use a supported HTTPS WhatsApp link; phone numbers must use international E.164 format.

### Policies

- Edit and save a draft, review the rendered preview, then explicitly confirm publication only after reviewing the text.
- Published history is read-only. If a revision conflict appears, load the latest draft and review before continuing.

### Refunds

- Review the payment attempt, eligible amount and history before requesting a refund.
- Confirm the exact amount and request only the intended operation. If the result is uncertain, use the displayed status/history before retrying; the same pending intent may be locked to prevent duplicates.
- A refund outcome does not rewrite the original payment record. Dated Bachs sandbox evidence is available; production merchant permissions, refund reconciliation and owner acceptance still require separate verification.

## Delivery and fulfilment

Use an approved owner deployment and a non-production order for the first walkthrough.

- The order detail page shows product payment, order, fulfilment and delivery-payment states separately. Fulfilment and delivery controls remain read-only until the API verifies the product payment as succeeded.
- Use **Mark processing**, then **Mark dispatched**, **Mark delivered** and **Mark returned** in sequence. Confirm each change in the dialog. A successful change reloads the order summary and audit history.
- Create a delivery quote by entering a positive amount in NGN. A new quote replaces any still-open quote. Accept or decline a quote through its confirmation dialog; an accepted quote is required before recording **Paid** or **Refunded** delivery statuses.
- Delivery payment records are manual owner observations of an off-site payment. They do not contact Bachs, verify a transaction, or change product payment status. Record only what has been checked through the separately approved process.
- A replacement quote starts with no payment observation. The previous quote's payment history stays attached to that older quote and does not count toward the replacement.
- If a stale-record or quote conflict appears, the page reloads the authoritative records. Review the latest quote/status and submit again only if the intended action is still valid; the page does not automatically retry a write.
- Use the history section to review recorded fulfilment transitions, quote changes and delivery-payment observations. It is an audit view, not a correction tool.
- The current contract permits delivery-payment transitions `unpaid → paid → refunded` or `unpaid → waived`; a quote must be accepted before `paid`/`refunded`. There is no UI to correct or replay an earlier quote's payment. Refunds are historical status observations and do not reverse funds or prove a refund transaction.

These instructions describe the merged application behavior, not owner acceptance or production verification. Record actual owner UAT separately on the intended deployment.

## Recover from errors

- **Session expired:** sign in again and reload the page before repeating a change.
- **Validation error:** correct the named field; unsaved values should remain visible for review.
- **Conflict:** reload the latest record, compare it with your intended change and reapply deliberately.
- **Service unavailable:** wait briefly, reload, and check whether the action already succeeded before retrying. Do not assume a timeout means a write failed.
- **Unexpected status or suspected duplicate:** stop and contact the Auray technical contact with the order/reference ID and approximate time. Do not send credentials, codes, tokens, or customer data in that report.

## Owner walkthrough and acceptance checklist

Run this checklist with an approved non-production account and synthetic records first. Mark each row Pass, Fail, or Not run and record the date/build; contact support if a step cannot be completed safely.

### Business Overview preview

Record the deployed preview URL and build, then mark each item **Pass**, **Fail**, or **Not run** with the test date. This is manual owner acceptance and is separate from automated CI.

- [ ] Open the Admin home on desktop and phone widths. Confirm the dashboard loads without a separate analytics page or an Add product button.
- [ ] Select each preset and Choose dates. Confirm overview, trends, and products respond to the selected range, while current orders, stock alerts, and recent orders stay unchanged.
- [ ] Open each KPI card body and confirm its displayed detail. Check net revenue against gross product sales less confirmed refunds, and confirm Orders paid / gross AOV behavior when there are no paid orders.
- [ ] Change trend interval and open exact figures. Confirm row values and displayed range agree with the selected report.
- [ ] Check customer metrics with the gate disabled, then enabled only in an approved reconciled test environment. Confirm disabled means **Unavailable**, while enabled counts linked profiles and separates unlinked paid orders.
- [ ] Change the product ranking between Gross sales and Purchased units and confirm ordering changes with the selected metric.
- [ ] Compare current order status/payment/outcome counts with the Orders, Refunds, and Fulfilment pages. Confirm the shortcuts open the intended pages.
- [ ] In a disposable test catalogue, adjust the global low-stock threshold in Settings and confirm Inventory alerts use available stock (on-hand less reserved) and the saved threshold.
- [ ] Confirm Recent orders rows and its navigation match the latest orders, regardless of the selected report period.
- [ ] Verify a genuinely empty store shows zero/empty states, not an error. With eligible synthetic paid orders/refunds, confirm populated cards and trends change accordingly. A zero metric alone does not indicate a failure.
- [ ] Exercise a failed analytics request or service interruption and confirm the affected section shows a safe retry state without hiding successfully loaded independent sections.
- [ ] Check keyboard operation, visible focus, dialog dismissal, and content fit at phone and desktop sizes.

- [ ] Sign in, complete MFA, open the dashboard, then sign out.
- [ ] Open Products and Categories; verify search, filtering and an edit to a disposable record.
- [ ] Open a product variant; verify displayed stock and review a validation/conflict message without risking real inventory.
- [ ] Upload a test image, enter alternative text, and remove it after confirming the intended image.
- [ ] Open an order and explain the separate product payment and fulfilment statuses shown.
- [ ] Edit a non-production business support field, save, reload and confirm the saved value; trigger a stale version conflict if the test environment supports it.
- [ ] Edit and preview a policy draft. Publish only a deliberately approved test policy in the non-production environment.
- [ ] Review refund eligibility and history in the approved sandbox; do not issue a live refund as a walkthrough step.
- [ ] In non-production, walk through an eligible fulfilment transition, a declined and replacement quote, and a manual delivery-payment observation. Verify the new quote has no inherited payment and inspect the audit history. Do not represent manual observations as gateway verification.
- [ ] Repeat navigation at phone and desktop widths and confirm keyboard focus is visible, dialogs can be dismissed, and no content is clipped.

Automated unit, integration and browser test results are recorded in the PR/CI and [admin QA coverage matrix](admin-qa-matrix.md). They are not owner UAT evidence. Owner acceptance is established only when the owner completes this checklist on the intended deployment and records the outcome separately.
