ALTER TABLE "payment_attempts" ADD COLUMN "provider_amount_paid" varchar(100);--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD COLUMN "provider_fee_amount" varchar(100);--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD COLUMN "provider_fee_currency" varchar(3);--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD COLUMN "provider_fee_paid_by" varchar(24);--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD COLUMN "provider_merchant_bears_cost" boolean;--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD COLUMN "provider_payment_method" varchar(80);--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_provider_fee_currency_format" CHECK ("payment_attempts"."provider_fee_currency" is null or "payment_attempts"."provider_fee_currency" ~ '^[A-Z]{3}$');--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_provider_amount_paid_format" CHECK ("payment_attempts"."provider_amount_paid" is null or "payment_attempts"."provider_amount_paid" ~ '^[0-9]+(\.[0-9]+)?$');--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_provider_fee_format" CHECK ("payment_attempts"."provider_fee_amount" is null or "payment_attempts"."provider_fee_amount" ~ '^[0-9]+(\.[0-9]+)?$');