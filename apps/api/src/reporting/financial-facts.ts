/**
 * Row returned by `financialFactsSql`.
 *
 * The query emits one row per eligible capture or independently
 * corroborated refund attempt. Capture and refund fields are mutually
 * exclusive for each row. Amounts are exact base-10 integer kobo strings;
 * timestamps are provider confirmation times. Keep each fact at its natural
 * grain and filter captures by `capturedAt` and refunds by `refundConfirmedAt`.
 * Consumers must not join these rows to order items before aggregating each
 * grain, which would multiply financial facts. Embed the exported SQL as a
 * read-only subquery instead of copying its eligibility predicates.
 */
export type FinancialFactRow = {
  factType: "capture" | "confirmed_refund";
  orderId: string;
  paymentAttemptId: string;
  capturedPrincipalKobo: string | null;
  capturedAt: Date | null;
  refundRequestId: string | null;
  refundAttemptId: string | null;
  refundedAmountKobo: string | null;
  refundConfirmedAt: Date | null;
};

/** Canonical financial evidence, at capture and refund-attempt grain. */
export const financialFactsSql = `
with eligible_captures as (
  select pa.id,pa.order_id,pa.amount_kobo,pa.provider_reference,pa.confirmed_at
    from payment_attempts pa join orders o on o.id=pa.order_id
   where pa.status='succeeded' and pa.provider='bachs' and pa.order_currency='NGN' and pa.provider_currency='NGN'
     and pa.amount_kobo=o.product_total_kobo
     and pa.provider_amount_unit='decimal_major'
     and pa.provider_amount ~ '^[0-9]+\\.[0-9]{2}$' and pa.provider_amount::numeric*100=pa.amount_kobo
     and pa.provider_amount_paid ~ '^[0-9]+\\.[0-9]{2}$'
     and pa.provider_reference is not null and pa.provider_session_id is not null and pa.confirmed_at is not null
     and pa.provider_fee_amount ~ '^[0-9]+\\.[0-9]{2}$' and pa.provider_fee_currency='NGN'
     and ((pa.provider_merchant_bears_cost=true and pa.provider_fee_paid_by='merchant' and pa.provider_amount_paid::numeric*100=pa.amount_kobo)
       or (pa.provider_merchant_bears_cost=false and pa.provider_fee_paid_by in ('merchant','platform') and pa.provider_amount_paid::numeric*100=pa.amount_kobo)
       or (pa.provider_merchant_bears_cost=false and coalesce(pa.provider_fee_paid_by,'customer')='customer'
         and pa.provider_amount_paid::numeric*100=pa.amount_kobo+pa.provider_fee_amount::numeric*100))
     and exists(select 1 from payment_events pe where pe.payment_attempt_id=pa.id and pe.next_status='succeeded'
       and pe.event_type='provider_reconciled_success' and pe.details->>'checkoutId'=pa.provider_session_id
       and pe.details->>'chargeId'=pa.provider_reference and pe.details->>'baseAmount'=pa.provider_amount
       and pe.details->>'amountPaid'=pa.provider_amount_paid and pe.details->>'feeAmount'=pa.provider_fee_amount
       and pe.details->>'feeCurrency'=pa.provider_fee_currency)
     and not exists(select 1 from payment_attempts unresolved where unresolved.order_id=pa.order_id and unresolved.status in ('disputed','underpaid','on_hold'))
), confirmed_refunds as (
  select ec.order_id,ec.id as payment_attempt_id,rr.id as refund_request_id,ra.id as refund_attempt_id,
         ((ra.refunded_amount::numeric*100)::bigint)::text as refunded_amount_kobo,ra.confirmed_at as refund_confirmed_at
    from eligible_captures ec
    join refund_requests rr on rr.payment_attempt_id=ec.id and rr.status='succeeded' and rr.currency='NGN'
    join refund_attempts ra on ra.refund_request_id=rr.id and ra.provider='bachs' and ra.status='succeeded'
      and ra.confirmed_at is not null and coalesce(ra.provider_currency,rr.currency)='NGN'
      and ra.provider_reference is not null and ra.provider_refund_id is not null and ra.provider_charge_id=ec.provider_reference
      and ra.provider_amount ~ '^[0-9]+\\.[0-9]{2}$' and ra.provider_amount::numeric*100=rr.amount_kobo
      and ra.refunded_amount ~ '^[0-9]+\\.[0-9]{2}$' and ra.refunded_amount::numeric*100<=rr.amount_kobo
      and exists(select 1 from refund_events re where re.refund_request_id=rr.id and re.refund_attempt_id=ra.id
        and re.event_type='provider.refund_succeeded' and re.status='succeeded'
        and re.details->>'chargeId'=ec.provider_reference and re.details->>'reference'=ra.provider_reference
        and re.details->>'providerRefundId'=ra.provider_refund_id
        and re.details->>'requestedAmount'=ra.provider_amount and re.details->>'refundedAmount'=ra.refunded_amount
        and re.details->>'currency'=coalesce(ra.provider_currency,rr.currency))
)
select 'capture'::text as "factType",ec.order_id as "orderId",ec.id as "paymentAttemptId",
       ec.amount_kobo::text as "capturedPrincipalKobo",ec.confirmed_at as "capturedAt",
       null::uuid as "refundRequestId",null::uuid as "refundAttemptId",null::text as "refundedAmountKobo",null::timestamptz as "refundConfirmedAt"
  from eligible_captures ec
union all
select 'confirmed_refund'::text as "factType",cr.order_id as "orderId",cr.payment_attempt_id as "paymentAttemptId",
       null::text as "capturedPrincipalKobo",null::timestamptz as "capturedAt",
       cr.refund_request_id as "refundRequestId",cr.refund_attempt_id as "refundAttemptId",
       cr.refunded_amount_kobo as "refundedAmountKobo",cr.refund_confirmed_at as "refundConfirmedAt"
  from confirmed_refunds cr`;

/** Existing customer API projection, derived only from the shared natural-grain facts. */
export const orderFinancialTotalsSql = `
select fact."orderId" as order_id,true as paid,
       (coalesce(sum(fact."capturedPrincipalKobo"::numeric) filter(where fact."factType"='capture'),0)
        - coalesce(sum(fact."refundedAmountKobo"::numeric) filter(where fact."factType"='confirmed_refund'),0))::text as net_kobo
  from (${financialFactsSql}) fact
 group by fact."orderId"`;
