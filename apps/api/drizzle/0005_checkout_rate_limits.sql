CREATE TABLE "checkout_rate_limits" (
	"client_key_hash" varchar(64) NOT NULL,
	"window_started_at" timestamp with time zone NOT NULL,
	"request_count" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "checkout_rate_limits_pk" PRIMARY KEY("client_key_hash","window_started_at"),
	CONSTRAINT "checkout_rate_limits_hash_format" CHECK ("checkout_rate_limits"."client_key_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "checkout_rate_limits_count_positive" CHECK ("checkout_rate_limits"."request_count" > 0)
);
--> statement-breakpoint
CREATE INDEX "checkout_rate_limits_window_idx" ON "checkout_rate_limits" USING btree ("window_started_at");