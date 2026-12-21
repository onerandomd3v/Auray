ALTER TABLE "refund_attempts" ADD CONSTRAINT "refund_attempts_v2_success_fee_evidence_check" CHECK ("refund_attempts"."fee_policy_version" = 1 or "refund_attempts"."status" <> 'succeeded' or ((
      "refund_attempts"."dispatch_fee_bearer" = 'org' and "refund_attempts"."provider_currency" = 'NGN' and "refund_attempts"."requested_amount" is not null
      and "refund_attempts"."refunded_amount" is not null and "refund_attempts"."provider_amount" is not null and "refund_attempts"."provider_fee_amount" is not null
      and "refund_attempts"."provider_fee_bearer" = 'org' and "refund_attempts"."provider_fee_amount"::numeric = 0
      and "refund_attempts"."provider_amount"::numeric = "refund_attempts"."requested_amount"::numeric and "refund_attempts"."refunded_amount"::numeric = "refund_attempts"."requested_amount"::numeric
    ) is true));

CREATE FUNCTION refund_attempts_v2_final_fee_evidence_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.fee_policy_version = 2 AND NEW.status = 'succeeded' AND NOT EXISTS (
    SELECT 1
    FROM refund_events re
    WHERE re.refund_attempt_id = NEW.id
      AND re.event_type = 'provider.refund_succeeded'
      AND re.status = 'succeeded'
      AND (re.details->>'feeAmount') ~ '^(0+)([.]0+)?$'
      AND re.details->>'feeBearer' = 'org'
      AND re.details->>'currency' = 'NGN'
  ) THEN
    RAISE EXCEPTION 'v2 refund success requires zero-fee evidence from its final provider result'
      USING ERRCODE = '23514', CONSTRAINT = 'refund_attempts_v2_final_fee_evidence_check';
  END IF;
  RETURN NEW;
END;
$$;

CREATE CONSTRAINT TRIGGER refund_attempts_v2_final_fee_evidence_check
AFTER INSERT OR UPDATE ON refund_attempts
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION refund_attempts_v2_final_fee_evidence_guard();
