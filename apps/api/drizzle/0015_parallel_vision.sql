ALTER TABLE "refund_attempts" DROP CONSTRAINT "refund_attempts_status_check";--> statement-breakpoint
ALTER TABLE "refund_events" DROP CONSTRAINT "refund_events_status_check";--> statement-breakpoint
ALTER TABLE "refund_requests" DROP CONSTRAINT "refund_requests_status_check";--> statement-breakpoint
ALTER TABLE "refund_attempts" ADD COLUMN "provider_idempotency_key" varchar(160);--> statement-breakpoint
ALTER TABLE "refund_attempts" ADD COLUMN "provider_refund_id" varchar(128);--> statement-breakpoint
ALTER TABLE "refund_attempts" ADD COLUMN "provider_charge_id" varchar(128);--> statement-breakpoint
ALTER TABLE "refund_attempts" ADD COLUMN "requested_amount" varchar(100);--> statement-breakpoint
ALTER TABLE "refund_attempts" ADD COLUMN "refunded_amount" varchar(100);--> statement-breakpoint
ALTER TABLE "refund_attempts" ADD COLUMN "provider_fee_amount" varchar(100);--> statement-breakpoint
ALTER TABLE "refund_attempts" ADD COLUMN "provider_fee_bearer" varchar(32);--> statement-breakpoint
ALTER TABLE "refund_attempts" ADD COLUMN "dispatched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "refund_attempts" ADD COLUMN "reconcile_lease_token" uuid;--> statement-breakpoint
ALTER TABLE "refund_attempts" ADD COLUMN "reconcile_lease_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "refund_attempts" ADD COLUMN "failure_code" varchar(80);--> statement-breakpoint
ALTER TABLE "refund_events" ADD COLUMN "provider_event_id" varchar(200);--> statement-breakpoint
ALTER TABLE "refund_events" ADD COLUMN "payload_sha256" varchar(64);--> statement-breakpoint
ALTER TABLE "refund_events" ADD COLUMN "signature_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "refund_requests" ADD COLUMN "request_hash" varchar(64);--> statement-breakpoint
ALTER TABLE "refund_requests" ADD COLUMN "provider_scope_hash" varchar(64);--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM refund_requests WHERE status IN ('requested','pending','succeeded') GROUP BY payment_attempt_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'refund migration found multiple active refunds for one payment attempt';
  END IF;
  IF EXISTS (SELECT 1 FROM refund_attempts GROUP BY refund_request_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'refund migration found multiple provider attempts for one request';
  END IF;
  IF EXISTS (SELECT 1 FROM refund_events WHERE provider_event_id IS NOT NULL GROUP BY provider_event_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'refund migration found duplicate provider event IDs';
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX "refund_attempts_provider_refund_id_uq" ON "refund_attempts" USING btree ("provider","provider_refund_id") WHERE "refund_attempts"."provider_refund_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "refund_attempts_one_attempt_per_request_uq" ON "refund_attempts" USING btree ("refund_request_id");--> statement-breakpoint
CREATE INDEX "refund_attempts_reconcile_idx" ON "refund_attempts" USING btree ("status","initiated_at") WHERE "refund_attempts"."status" in ('pending', 'ambiguous');--> statement-breakpoint
CREATE UNIQUE INDEX "refund_events_provider_event_uq" ON "refund_events" USING btree ("provider_event_id") WHERE "refund_events"."provider_event_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "refund_requests_one_active_per_payment_uq" ON "refund_requests" USING btree ("payment_attempt_id") WHERE "refund_requests"."status" in ('requested', 'pending', 'ambiguous', 'succeeded');--> statement-breakpoint
ALTER TABLE "refund_attempts" ADD CONSTRAINT "refund_attempts_requested_amount_format" CHECK ("refund_attempts"."requested_amount" is null or "refund_attempts"."requested_amount" ~ '^[0-9]+(\.[0-9]+)?$');--> statement-breakpoint
ALTER TABLE "refund_attempts" ADD CONSTRAINT "refund_attempts_refunded_amount_format" CHECK ("refund_attempts"."refunded_amount" is null or "refund_attempts"."refunded_amount" ~ '^[0-9]+(\.[0-9]+)?$');--> statement-breakpoint
ALTER TABLE "refund_attempts" ADD CONSTRAINT "refund_attempts_fee_amount_format" CHECK ("refund_attempts"."provider_fee_amount" is null or "refund_attempts"."provider_fee_amount" ~ '^[0-9]+(\.[0-9]+)?$');--> statement-breakpoint
ALTER TABLE "refund_attempts" ADD CONSTRAINT "refund_attempts_status_check" CHECK ("refund_attempts"."status" in ('requested', 'pending', 'ambiguous', 'succeeded', 'failed'));--> statement-breakpoint
ALTER TABLE "refund_events" ADD CONSTRAINT "refund_events_hash_format" CHECK ("refund_events"."payload_sha256" is null or "refund_events"."payload_sha256" ~ '^[0-9a-f]{64}$');--> statement-breakpoint
ALTER TABLE "refund_events" ADD CONSTRAINT "refund_events_status_check" CHECK ("refund_events"."status" in ('requested', 'pending', 'ambiguous', 'succeeded', 'failed', 'cancelled'));--> statement-breakpoint
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_hash_format" CHECK ("refund_requests"."request_hash" is null or "refund_requests"."request_hash" ~ '^[0-9a-f]{64}$');--> statement-breakpoint
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_scope_hash_format" CHECK ("refund_requests"."provider_scope_hash" is null or "refund_requests"."provider_scope_hash" ~ '^[0-9a-f]{64}$');--> statement-breakpoint
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_status_check" CHECK ("refund_requests"."status" in ('requested', 'pending', 'ambiguous', 'succeeded', 'failed', 'cancelled'));
