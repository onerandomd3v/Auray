CREATE TABLE "mcp_audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_record_id" uuid,
	"action" varchar(64) NOT NULL,
	"outcome" varchar(24) NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_audit_outcome_check" CHECK ("mcp_audit_events"."outcome" in ('succeeded', 'denied', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "mcp_clients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" text NOT NULL,
	"client_name" varchar(160) NOT NULL,
	"application_type" varchar(16) NOT NULL,
	"redirect_uris" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "mcp_clients_client_id_unique" UNIQUE("client_id"),
	CONSTRAINT "mcp_clients_type_check" CHECK ("mcp_clients"."application_type" in ('web', 'native')),
	CONSTRAINT "mcp_clients_redirect_array" CHECK (jsonb_typeof("mcp_clients"."redirect_uris") = 'array')
);
--> statement-breakpoint
CREATE TABLE "mcp_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"provider_grant_id" varchar(512),
	"scopes" text[] NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"consented_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "mcp_grants_provider_grant_id_unique" UNIQUE("provider_grant_id"),
	CONSTRAINT "mcp_grants_version_positive" CHECK ("mcp_grants"."version" > 0),
	CONSTRAINT "mcp_grants_scopes_nonempty" CHECK (cardinality("mcp_grants"."scopes") > 0)
);
--> statement-breakpoint
CREATE TABLE "mcp_oauth_records" (
	"model" varchar(64) NOT NULL,
	"record_id" varchar(512) NOT NULL,
	"payload" jsonb NOT NULL,
	"grant_id" varchar(512),
	"uid" varchar(512),
	"user_code" varchar(512),
	"expires_at" timestamp with time zone,
	"consumed_at" bigint,
	CONSTRAINT "mcp_oauth_records_pk" PRIMARY KEY("model","record_id")
);
--> statement-breakpoint
CREATE TABLE "mcp_owner_settings" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"access_enabled" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" smallint,
	CONSTRAINT "mcp_owner_settings_singleton_id" CHECK ("mcp_owner_settings"."id" = 1)
);
--> statement-breakpoint
ALTER TABLE "mcp_audit_events" ADD CONSTRAINT "mcp_audit_events_client_record_id_mcp_clients_id_fk" FOREIGN KEY ("client_record_id") REFERENCES "public"."mcp_clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_grants" ADD CONSTRAINT "mcp_grants_client_id_mcp_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."mcp_clients"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_owner_settings" ADD CONSTRAINT "mcp_owner_settings_updated_by_admin_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."admin_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_audit_events_recent_idx" ON "mcp_audit_events" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_grants_one_active_per_client" ON "mcp_grants" USING btree ("client_id") WHERE "mcp_grants"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "mcp_oauth_records_expiry_idx" ON "mcp_oauth_records" USING btree ("expires_at") WHERE "mcp_oauth_records"."expires_at" is not null;--> statement-breakpoint
CREATE INDEX "mcp_oauth_records_uid_idx" ON "mcp_oauth_records" USING btree ("model","uid") WHERE "mcp_oauth_records"."uid" is not null;--> statement-breakpoint
CREATE INDEX "mcp_oauth_records_grant_idx" ON "mcp_oauth_records" USING btree ("grant_id") WHERE "mcp_oauth_records"."grant_id" is not null;
--> statement-breakpoint
INSERT INTO "mcp_owner_settings" ("id") VALUES (1) ON CONFLICT ("id") DO NOTHING;
