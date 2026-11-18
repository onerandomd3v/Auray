CREATE TABLE "admin_mfa_recovery_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"admin_user_id" smallint NOT NULL,
	"token_hash" varchar(64) NOT NULL,
	"csrf_token_hash" varchar(64) NOT NULL,
	"pending_totp_secret_encrypted" text NOT NULL,
	"requires_password_setup" boolean DEFAULT false NOT NULL,
	"credential_version" integer NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "admin_mfa_recovery_grants_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "admin_mfa_recovery_grants_hash_format" CHECK ("admin_mfa_recovery_grants"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "admin_mfa_recovery_grants_csrf_hash_format" CHECK ("admin_mfa_recovery_grants"."csrf_token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "admin_mfa_recovery_grants_credential_version_positive" CHECK ("admin_mfa_recovery_grants"."credential_version" > 0),
	CONSTRAINT "admin_mfa_recovery_grants_attempts_check" CHECK ("admin_mfa_recovery_grants"."attempts" >= 0 and "admin_mfa_recovery_grants"."attempts" <= 5),
	CONSTRAINT "admin_mfa_recovery_grants_expiry_after_creation" CHECK ("admin_mfa_recovery_grants"."expires_at" > "admin_mfa_recovery_grants"."created_at")
);
--> statement-breakpoint
ALTER TABLE "admin_auth_challenges" DROP CONSTRAINT "admin_auth_challenges_purpose_check";--> statement-breakpoint
ALTER TABLE "admin_users" ADD COLUMN "mfa_state" varchar(24) DEFAULT 'initial_enrollment' NOT NULL;--> statement-breakpoint
UPDATE "admin_users" u SET "mfa_state" = CASE
	WHEN u."totp_secret_encrypted" IS NOT NULL AND u."totp_enabled_at" IS NOT NULL THEN 'active'
	WHEN EXISTS (SELECT 1 FROM "audit_events" a WHERE a."actor_admin_id"=u."id" AND a."action"='admin.bootstrap_completed')
		AND NOT EXISTS (SELECT 1 FROM "audit_events" a WHERE (a."actor_admin_id"=u."id" OR a."action"='admin.operator_recovery') AND a."action" IN ('admin.mfa_recovery_started','admin.operator_recovery')) THEN 'initial_enrollment'
	ELSE 'recovery_pending'
END;--> statement-breakpoint
UPDATE "admin_sessions" s SET "revoked_at" = coalesce(s."revoked_at", now())
FROM "admin_users" u WHERE s."admin_user_id"=u."id" AND u."mfa_state"<>'active';--> statement-breakpoint
ALTER TABLE "admin_mfa_recovery_grants" ADD CONSTRAINT "admin_mfa_recovery_grants_admin_user_id_admin_users_id_fk" FOREIGN KEY ("admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admin_mfa_recovery_grants_expiry_idx" ON "admin_mfa_recovery_grants" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "admin_auth_challenges" ADD CONSTRAINT "admin_auth_challenges_purpose_check" CHECK ("admin_auth_challenges"."purpose" in ('enroll', 'verify', 'recovery'));--> statement-breakpoint
ALTER TABLE "admin_users" ADD CONSTRAINT "admin_users_mfa_state_check" CHECK ("admin_users"."mfa_state" in ('initial_enrollment', 'active', 'recovery_pending'));
