import { financialFactsSql } from "../reporting/financial-facts.js";

/** Shared order-level payment projection for owner order and customer history APIs. */
export const adminOrderPaymentStateSql = `
select pa.order_id,
  case
    when bool_or(pa.status='disputed') then 'disputed'
    when bool_or(pa.status='underpaid') then 'underpaid'
    when bool_or(pa.status='on_hold') then 'on_hold'
    when bool_or(pa.status='succeeded') then
      case
        when exists (select 1 from refund_requests rr join payment_attempts rpa on rpa.id=rr.payment_attempt_id where rpa.order_id=pa.order_id and rpa.status='succeeded' and rr.status='succeeded') and coalesce((select sum(rr.amount_kobo) from refund_requests rr join payment_attempts rpa on rpa.id=rr.payment_attempt_id where rpa.order_id=pa.order_id and rpa.status='succeeded' and rr.status='succeeded'),0) >= coalesce(sum(pa.amount_kobo) filter (where pa.status='succeeded'),0) then 'refunded'
        when exists (select 1 from refund_requests rr join payment_attempts rpa on rpa.id=rr.payment_attempt_id where rpa.order_id=pa.order_id and rr.status in ('requested','pending','ambiguous')) then 'refund_pending'
        when coalesce((select sum(rr.amount_kobo) from refund_requests rr join payment_attempts rpa on rpa.id=rr.payment_attempt_id where rpa.order_id=pa.order_id and rpa.status='succeeded' and rr.status='succeeded'),0) > 0 then 'partially_refunded'
        else 'paid'
      end
    when bool_or(pa.status='pending') or bool_or(pa.status='created') then 'pending'
    when bool_or(pa.status='cancelled') then 'cancelled'
    else 'failed'
  end as status
from payment_attempts pa group by pa.order_id`;

/** Customer-safe payment projection based on canonical reconciled capture facts. */
export const customerOrderPaymentStateSql = `
select case
    when exists(select 1 from payment_attempts pa where pa.order_id=o.id and pa.status='disputed') then 'disputed'
    when exists(select 1 from payment_attempts pa where pa.order_id=o.id and pa.status='underpaid') then 'underpaid'
    when exists(select 1 from payment_attempts pa where pa.order_id=o.id and pa.status='on_hold') then 'on_hold'
    when exists(select 1 from (${financialFactsSql}) fact where fact."orderId"=o.id and fact."factType"='capture') then 'paid'
    when exists(select 1 from payment_attempts pa where pa.order_id=o.id and pa.status='succeeded') then 'on_hold'
    when exists(select 1 from payment_attempts pa where pa.order_id=o.id and pa.status in ('pending','created')) then 'pending'
    when exists(select 1 from payment_attempts pa where pa.order_id=o.id and pa.status='cancelled') then 'cancelled'
    when exists(select 1 from payment_attempts pa where pa.order_id=o.id and pa.status='failed') then 'failed'
    else 'pending'
  end as status`;
