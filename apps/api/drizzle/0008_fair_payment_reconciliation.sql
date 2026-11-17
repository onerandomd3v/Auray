DROP INDEX "payment_attempts_reconcile_idx";--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD COLUMN "reconcile_attempted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "provider_webhook_events" ADD COLUMN "processing_attempted_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "payment_attempts_reconcile_idx" ON "payment_attempts" USING btree ("status","reconcile_attempted_at","created_at") WHERE "payment_attempts"."status" in ('pending', 'underpaid', 'on_hold', 'cancelled');