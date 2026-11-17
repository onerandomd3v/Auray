CREATE TABLE "payment_initiation_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"payment_attempt_id" uuid NOT NULL,
	"token_hash" varchar(64) NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "payment_initiation_tokens_payment_attempt_id_unique" UNIQUE("payment_attempt_id"),
	CONSTRAINT "payment_initiation_tokens_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "payment_initiation_tokens_hash_format" CHECK ("payment_initiation_tokens"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "payment_initiation_tokens_expiry_after_issue" CHECK ("payment_initiation_tokens"."expires_at" > "payment_initiation_tokens"."issued_at")
);
--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD COLUMN "provider_session_id" varchar(128);--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD COLUMN "provider_checkout_url" text;--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD COLUMN "provider_session_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD COLUMN "provider_request_hash" varchar(64);--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD COLUMN "provider_scope_hash" varchar(64);--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD COLUMN "provider_request_dispatched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD COLUMN "reconcile_lease_token" uuid;--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD COLUMN "reconcile_lease_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "provider_webhook_events" ADD COLUMN "provider_session_id" varchar(128);--> statement-breakpoint
ALTER TABLE "provider_webhook_events" ADD COLUMN "provider_charge_id" varchar(128);--> statement-breakpoint
ALTER TABLE "provider_webhook_events" ADD COLUMN "provider_order_reference" varchar(180);--> statement-breakpoint
ALTER TABLE "payment_initiation_tokens" ADD CONSTRAINT "payment_initiation_tokens_payment_attempt_id_payment_attempts_id_fk" FOREIGN KEY ("payment_attempt_id") REFERENCES "public"."payment_attempts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_initiation_tokens_expiry_idx" ON "payment_initiation_tokens" USING btree ("expires_at") WHERE "payment_initiation_tokens"."revoked_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_attempts_provider_session_uq" ON "payment_attempts" USING btree ("provider","provider_session_id") WHERE "payment_attempts"."provider_session_id" is not null;--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_request_hash_format" CHECK ("payment_attempts"."provider_request_hash" is null or "payment_attempts"."provider_request_hash" ~ '^[0-9a-f]{64}$');--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_scope_hash_format" CHECK ("payment_attempts"."provider_scope_hash" is null or "payment_attempts"."provider_scope_hash" ~ '^[0-9a-f]{64}$');