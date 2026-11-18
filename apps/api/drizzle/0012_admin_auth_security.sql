CREATE TABLE "admin_auth_challenges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" varchar(64) NOT NULL,
	"credential_version" integer NOT NULL,
	"csrf_token_hash" varchar(64) NOT NULL,
	"purpose" varchar(16) NOT NULL,
	"pending_totp_secret_encrypted" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "admin_auth_challenges_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "admin_auth_challenges_purpose_check" CHECK ("admin_auth_challenges"."purpose" in ('enroll', 'verify')),
	CONSTRAINT "admin_auth_challenges_attempts_check" CHECK ("admin_auth_challenges"."attempts" >= 0 and "admin_auth_challenges"."attempts" <= 5),
	CONSTRAINT "admin_auth_challenges_token_hash_format" CHECK ("admin_auth_challenges"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "admin_auth_challenges_credential_version_positive" CHECK ("admin_auth_challenges"."credential_version" > 0),
	CONSTRAINT "admin_auth_challenges_csrf_hash_format" CHECK ("admin_auth_challenges"."csrf_token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "admin_auth_challenges_expiry_after_creation" CHECK ("admin_auth_challenges"."expires_at" > "admin_auth_challenges"."created_at")
);
--> statement-breakpoint
CREATE TABLE "admin_auth_rate_limits" (
	"bucket_hash" varchar(64) NOT NULL,
	"window_started_at" timestamp with time zone NOT NULL,
	"attempt_count" integer NOT NULL,
	CONSTRAINT "admin_auth_rate_limits_pk" PRIMARY KEY("bucket_hash","window_started_at"),
	CONSTRAINT "admin_auth_rate_limits_hash_format" CHECK ("admin_auth_rate_limits"."bucket_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "admin_auth_rate_limits_count_positive" CHECK ("admin_auth_rate_limits"."attempt_count" > 0)
);
--> statement-breakpoint
CREATE TABLE "admin_recovery_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"admin_user_id" smallint NOT NULL,
	"code_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "admin_sessions" ADD COLUMN "csrf_token_hash" varchar(64);--> statement-breakpoint
ALTER TABLE "admin_sessions" ADD COLUMN "credential_version" integer;--> statement-breakpoint
UPDATE "admin_sessions" SET "csrf_token_hash" = repeat('0',64), "credential_version" = 1, "revoked_at" = coalesce("revoked_at", now());--> statement-breakpoint
ALTER TABLE "admin_sessions" ALTER COLUMN "csrf_token_hash" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "admin_sessions" ALTER COLUMN "credential_version" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "admin_users" ADD COLUMN "totp_secret_encrypted" text;--> statement-breakpoint
ALTER TABLE "admin_users" ADD COLUMN "totp_enabled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "admin_users" ADD COLUMN "totp_last_step" bigint;--> statement-breakpoint
ALTER TABLE "admin_users" ADD COLUMN "credential_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "admin_recovery_codes" ADD CONSTRAINT "admin_recovery_codes_admin_user_id_admin_users_id_fk" FOREIGN KEY ("admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admin_auth_challenges_expiry_idx" ON "admin_auth_challenges" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "admin_auth_rate_limits_window_idx" ON "admin_auth_rate_limits" USING btree ("window_started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "admin_recovery_codes_code_hash_uq" ON "admin_recovery_codes" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX "admin_recovery_codes_owner_active_idx" ON "admin_recovery_codes" USING btree ("admin_user_id","used_at");--> statement-breakpoint
ALTER TABLE "admin_sessions" ADD CONSTRAINT "admin_sessions_csrf_hash_format" CHECK ("admin_sessions"."csrf_token_hash" ~ '^[0-9a-f]{64}$');--> statement-breakpoint
ALTER TABLE "admin_sessions" ADD CONSTRAINT "admin_sessions_credential_version_positive" CHECK ("admin_sessions"."credential_version" > 0);--> statement-breakpoint
ALTER TABLE "admin_users" ADD CONSTRAINT "admin_users_credential_version_positive" CHECK ("admin_users"."credential_version" > 0);
