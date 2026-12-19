CREATE TABLE "customer_auth_challenges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"canonical_email" varchar(320) NOT NULL,
	"flow_id_hash" varchar(64) NOT NULL,
	"purpose" varchar(24) DEFAULT 'customer_sign_in' NOT NULL,
	"code_mac" varchar(64) NOT NULL,
	"mac_key_id" varchar(32) NOT NULL,
	"delivery_ciphertext" text,
	"delivery_key_id" varchar(32),
	"attempt_count" smallint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"resend_after" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"superseded_at" timestamp with time zone,
	"delivery_outbox_id" uuid,
	"metadata_delete_after" timestamp with time zone NOT NULL,
	CONSTRAINT "customer_auth_challenges_email_nonempty" CHECK (length("customer_auth_challenges"."canonical_email") between 3 and 320),
	CONSTRAINT "customer_auth_challenges_flow_hash_format" CHECK ("customer_auth_challenges"."flow_id_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "customer_auth_challenges_mac_format" CHECK ("customer_auth_challenges"."code_mac" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "customer_auth_challenges_key_id_format" CHECK ("customer_auth_challenges"."mac_key_id" ~ '^[A-Za-z_][A-Za-z0-9_-]{0,31}$'),
	CONSTRAINT "customer_auth_challenges_delivery_key_pair" CHECK (("customer_auth_challenges"."delivery_ciphertext" is null and "customer_auth_challenges"."delivery_key_id" is null) or ("customer_auth_challenges"."delivery_ciphertext" is not null and "customer_auth_challenges"."delivery_key_id" is not null)),
	CONSTRAINT "customer_auth_challenges_delivery_key_id_format" CHECK ("customer_auth_challenges"."delivery_key_id" is null or "customer_auth_challenges"."delivery_key_id" ~ '^[A-Za-z_][A-Za-z0-9_-]{0,31}$'),
	CONSTRAINT "customer_auth_challenges_purpose_check" CHECK ("customer_auth_challenges"."purpose" = 'customer_sign_in'),
	CONSTRAINT "customer_auth_challenges_attempts_check" CHECK ("customer_auth_challenges"."attempt_count" between 0 and 5),
	CONSTRAINT "customer_auth_challenges_expiry_after_creation" CHECK ("customer_auth_challenges"."expires_at" > "customer_auth_challenges"."created_at"),
	CONSTRAINT "customer_auth_challenges_resend_after_creation" CHECK ("customer_auth_challenges"."resend_after" >= "customer_auth_challenges"."created_at"),
	CONSTRAINT "customer_auth_challenges_terminal_state_check" CHECK (not ("customer_auth_challenges"."consumed_at" is not null and "customer_auth_challenges"."superseded_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "customer_auth_rate_limits" (
	"scope" varchar(40) NOT NULL,
	"subject_key_hash" varchar(64) NOT NULL,
	"window_started_at" timestamp with time zone NOT NULL,
	"request_count" integer NOT NULL,
	CONSTRAINT "customer_auth_rate_limits_pk" PRIMARY KEY("scope","subject_key_hash","window_started_at"),
	CONSTRAINT "customer_auth_rate_limits_scope_check" CHECK ("customer_auth_rate_limits"."scope" in ('challenge_email_15m', 'challenge_email_1d', 'challenge_ip_15m', 'verify_email_15m', 'verify_ip_15m', 'delivery_15m', 'delivery_1d')),
	CONSTRAINT "customer_auth_rate_limits_hash_format" CHECK ("customer_auth_rate_limits"."subject_key_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "customer_auth_rate_limits_count_positive" CHECK ("customer_auth_rate_limits"."request_count" > 0)
);
--> statement-breakpoint
CREATE TABLE "customer_identities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"canonical_email" varchar(320) NOT NULL,
	"normalizer_version" smallint DEFAULT 1 NOT NULL,
	"verified_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"disabled_at" timestamp with time zone,
	CONSTRAINT "customer_identities_canonical_email_unique" UNIQUE("canonical_email"),
	CONSTRAINT "customer_identities_email_nonempty" CHECK (length("customer_identities"."canonical_email") between 3 and 320),
	CONSTRAINT "customer_identities_normalizer_positive" CHECK ("customer_identities"."normalizer_version" > 0)
);
--> statement-breakpoint
CREATE TABLE "customer_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identity_id" uuid NOT NULL,
	"token_hash" varchar(64) NOT NULL,
	"csrf_token_hash" varchar(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"idle_expires_at" timestamp with time zone NOT NULL,
	"absolute_expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"metadata_delete_after" timestamp with time zone NOT NULL,
	CONSTRAINT "customer_sessions_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "customer_sessions_token_hash_format" CHECK ("customer_sessions"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "customer_sessions_csrf_hash_format" CHECK ("customer_sessions"."csrf_token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "customer_sessions_idle_expiry_check" CHECK ("customer_sessions"."idle_expires_at" <= "customer_sessions"."absolute_expires_at")
);
--> statement-breakpoint
ALTER TABLE "customer_sessions" ADD CONSTRAINT "customer_sessions_identity_id_customer_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."customer_identities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "customer_auth_challenges_email_created_idx" ON "customer_auth_challenges" USING btree ("canonical_email","created_at");--> statement-breakpoint
CREATE INDEX "customer_auth_challenges_flow_email_created_idx" ON "customer_auth_challenges" USING btree ("flow_id_hash","canonical_email","created_at");--> statement-breakpoint
CREATE INDEX "customer_auth_challenges_expiry_idx" ON "customer_auth_challenges" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "customer_auth_challenges_metadata_retention_idx" ON "customer_auth_challenges" USING btree ("metadata_delete_after");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_auth_challenges_outbox_uidx" ON "customer_auth_challenges" USING btree ("delivery_outbox_id");--> statement-breakpoint
CREATE INDEX "customer_auth_rate_limits_window_idx" ON "customer_auth_rate_limits" USING btree ("window_started_at");--> statement-breakpoint
CREATE INDEX "customer_sessions_identity_expiry_idx" ON "customer_sessions" USING btree ("identity_id","absolute_expires_at");--> statement-breakpoint
CREATE INDEX "customer_sessions_metadata_retention_idx" ON "customer_sessions" USING btree ("metadata_delete_after");