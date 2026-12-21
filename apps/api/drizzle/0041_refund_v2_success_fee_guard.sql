ALTER TABLE "refund_attempts" ADD CONSTRAINT "refund_attempts_v2_success_fee_evidence_check" CHECK ("refund_attempts"."fee_policy_version" = 1 or "refund_attempts"."status" <> 'succeeded' or (
      "refund_attempts"."dispatch_fee_bearer" = 'org' and "refund_attempts"."provider_currency" = 'NGN' and "refund_attempts"."requested_amount" is not null
      and "refund_attempts"."refunded_amount" is not null and "refund_attempts"."provider_amount" is not null and "refund_attempts"."provider_fee_amount" is not null
      and "refund_attempts"."provider_fee_bearer" = 'org' and "refund_attempts"."provider_fee_amount"::numeric = 0
      and "refund_attempts"."provider_amount"::numeric = "refund_attempts"."requested_amount"::numeric and "refund_attempts"."refunded_amount"::numeric = "refund_attempts"."requested_amount"::numeric
    ));