import { adminOrderPaymentStateSql } from "./order-payment-state.sql.js";

/** Shared, authoritative paid-order eligibility used by the fulfilment queue and analytics. */
export const fulfilmentEligibilityCtesSql = `
payment_state as (${adminOrderPaymentStateSql}), latest_payment as (
  select distinct on (order_id) order_id,status from payment_attempts where provider='bachs'
  order by order_id,created_at desc,id desc
), fulfilment_eligible as (
  select o.id,o.created_at,o.fulfilment_status,coalesce(ps.status,'pending') as payment_status
  from orders o
  left join payment_state ps on ps.order_id=o.id
  left join latest_payment lp on lp.order_id=o.id
  where o.order_status='paid' and lp.status='succeeded'
    and (
      (o.fulfilment_status in ('unfulfilled','processing','dispatched') and ps.status='paid'
        and not exists(select 1 from refund_requests rr join payment_attempts rpa on rpa.id=rr.payment_attempt_id
          where rpa.order_id=o.id and rr.status in ('requested','pending','ambiguous','succeeded')))
      or (o.fulfilment_status in ('delivered','returned') and ps.status in ('paid','partially_refunded','refund_pending','refunded'))
    )
)`;
