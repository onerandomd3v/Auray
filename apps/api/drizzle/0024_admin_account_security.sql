CREATE TABLE "admin_account_security_challenges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"admin_user_id" smallint NOT NULL,
	"token_hash" varchar(64) NOT NULL,
	"token_key_id" varchar(32) NOT NULL,
	"purpose" varchar(24) NOT NULL,
	"target_email" varchar(320) NOT NULL,
	"credential_version" integer NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "admin_account_security_challenges_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "admin_account_security_challenges_hash_format" CHECK ("admin_account_security_challenges"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "admin_account_security_challenges_key_id_format" CHECK ("admin_account_security_challenges"."token_key_id" ~ '^[A-Za-z_][A-Za-z0-9_-]{0,31}$'),
	CONSTRAINT "admin_account_security_challenges_purpose_check" CHECK ("admin_account_security_challenges"."purpose" in ('password_reset', 'email_verification')),
	CONSTRAINT "admin_account_security_challenges_credential_version_positive" CHECK ("admin_account_security_challenges"."credential_version" > 0),
	CONSTRAINT "admin_account_security_challenges_attempts_check" CHECK ("admin_account_security_challenges"."attempts" >= 0 and "admin_account_security_challenges"."attempts" <= 5),
	CONSTRAINT "admin_account_security_challenges_expiry_after_creation" CHECK ("admin_account_security_challenges"."expires_at" > "admin_account_security_challenges"."created_at"),
	CONSTRAINT "admin_account_security_challenges_terminal_state_check" CHECK ("admin_account_security_challenges"."consumed_at" is null or "admin_account_security_challenges"."revoked_at" is null)
);
--> statement-breakpoint
ALTER TABLE "admin_account_security_challenges" ADD CONSTRAINT "admin_account_security_challenges_admin_user_id_admin_users_id_fk" FOREIGN KEY ("admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admin_account_security_challenges_owner_purpose_expiry_idx" ON "admin_account_security_challenges" USING btree ("admin_user_id","purpose","expires_at");--> statement-breakpoint
CREATE INDEX "admin_account_security_challenges_expiry_idx" ON "admin_account_security_challenges" USING btree ("expires_at");