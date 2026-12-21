ALTER TABLE "refund_attempts" ADD COLUMN "fee_policy_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "refund_attempts" ADD CONSTRAINT "refund_attempts_fee_policy_version_check" CHECK ("refund_attempts"."fee_policy_version" in (1,2));
