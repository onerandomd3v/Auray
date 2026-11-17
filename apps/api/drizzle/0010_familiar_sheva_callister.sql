-- Legacy success rows without persisted provider evidence become explicit manual-review holds.
CREATE TEMP TABLE cod411_legacy_unverified_successes ON COMMIT DROP AS
SELECT id, order_id
FROM payment_attempts
WHERE status = 'succeeded'
  AND (provider <> 'bachs' OR provider_reference IS NULL OR provider_session_id IS NULL
    OR provider_currency IS DISTINCT FROM 'NGN' OR provider_amount IS NULL
    OR provider_amount_paid IS NULL OR confirmed_at IS NULL);--> statement-breakpoint
UPDATE payment_attempts pa
SET status = 'on_hold', updated_at = clock_timestamp()
FROM cod411_legacy_unverified_successes legacy
WHERE pa.id = legacy.id;--> statement-breakpoint
UPDATE orders o
SET order_status = 'on_hold', updated_at = clock_timestamp()
FROM cod411_legacy_unverified_successes legacy
WHERE o.id = legacy.order_id AND o.order_status = 'paid';--> statement-breakpoint
INSERT INTO payment_events (payment_attempt_id, event_type, previous_status, next_status, details)
SELECT id, 'cod411_legacy_success_evidence_missing', 'succeeded', 'on_hold',
       '{"reason":"historical success lacked required Bachs provider evidence; manual review required"}'::jsonb
FROM cod411_legacy_unverified_successes;--> statement-breakpoint
INSERT INTO audit_events (action, entity_type, entity_id, details)
SELECT 'payments.legacy_success_evidence_missing', 'payment_attempt', id::text,
       jsonb_build_object('orderId', order_id, 'resolution', 'on_hold', 'evidenceRequired', true)
FROM cod411_legacy_unverified_successes;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_attempts_one_capture_per_order_uq" ON "payment_attempts" USING btree ("order_id") WHERE "payment_attempts"."provider" = 'bachs' and "payment_attempts"."status" in ('succeeded', 'on_hold') and "payment_attempts"."provider_reference" is not null;--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_succeeded_evidence_check" CHECK ("payment_attempts"."status" <> 'succeeded' or ("payment_attempts"."provider" = 'bachs' and "payment_attempts"."provider_reference" is not null and "payment_attempts"."provider_session_id" is not null and "payment_attempts"."provider_currency" = 'NGN' and "payment_attempts"."provider_amount" is not null and "payment_attempts"."provider_amount_paid" is not null and "payment_attempts"."confirmed_at" is not null)) NOT VALID;
