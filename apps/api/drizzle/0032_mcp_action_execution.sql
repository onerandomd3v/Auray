CREATE TABLE "mcp_action_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"action_id" uuid NOT NULL,
	"actor_type" varchar(16) NOT NULL,
	"owner_admin_id" smallint,
	"integration_id" uuid,
	"oauth_client_id" text,
	"capability" varchar(80) NOT NULL,
	"event" varchar(24) NOT NULL,
	"outcome" varchar(16) NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_action_events_actor_check" CHECK ("mcp_action_events"."actor_type" in ('owner', 'integration', 'system')),
	CONSTRAINT "mcp_action_events_outcome_check" CHECK ("mcp_action_events"."outcome" in ('succeeded', 'denied', 'failed', 'uncertain'))
);
--> statement-breakpoint
CREATE TABLE "mcp_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_admin_id" smallint NOT NULL,
	"integration_id" uuid NOT NULL,
	"oauth_client_id" text NOT NULL,
	"capability" varchar(80) NOT NULL,
	"schema_version" integer DEFAULT 1 NOT NULL,
	"normalized_arguments" jsonb,
	"request_digest" varchar(64) NOT NULL,
	"idempotency_key" varchar(128) NOT NULL,
	"operation_target" varchar(240) NOT NULL,
	"expected_state" jsonb NOT NULL,
	"required_scopes" text[] NOT NULL,
	"grant_version" integer NOT NULL,
	"risk" varchar(16) NOT NULL,
	"status" varchar(16) NOT NULL,
	"approval_owner_admin_id" smallint,
	"approved_at" timestamp with time zone,
	"verification_evidence" jsonb,
	"expires_at" timestamp with time zone NOT NULL,
	"execution_started_at" timestamp with time zone,
	"execution_finished_at" timestamp with time zone,
	"outcome" varchar(16),
	"safe_result" jsonb,
	"safe_failure_code" varchar(80),
	"provider_intent_reference" varchar(200),
	"audit_correlation_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_actions_schema_version_positive" CHECK ("mcp_actions"."schema_version" > 0),
	CONSTRAINT "mcp_actions_request_digest_format" CHECK ("mcp_actions"."request_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "mcp_actions_grant_version_positive" CHECK ("mcp_actions"."grant_version" > 0),
	CONSTRAINT "mcp_actions_risk_check" CHECK ("mcp_actions"."risk" in ('routine', 'sensitive', 'high-impact')),
	CONSTRAINT "mcp_actions_status_check" CHECK ("mcp_actions"."status" in ('pending', 'approved', 'rejected', 'expired', 'executing', 'committed', 'stale', 'failed', 'uncertain', 'revoked')),
	CONSTRAINT "mcp_actions_outcome_check" CHECK ("mcp_actions"."outcome" is null or "mcp_actions"."outcome" in ('committed', 'failed', 'uncertain')),
	CONSTRAINT "mcp_actions_scopes_nonempty" CHECK (cardinality("mcp_actions"."required_scopes") > 0),
	CONSTRAINT "mcp_actions_argument_retention_state" CHECK ("mcp_actions"."normalized_arguments" is not null or "mcp_actions"."status" in ('committed', 'rejected', 'expired', 'stale', 'failed', 'uncertain', 'revoked'))
);
--> statement-breakpoint
ALTER TABLE "mcp_action_events" ADD CONSTRAINT "mcp_action_events_action_id_mcp_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."mcp_actions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_action_events" ADD CONSTRAINT "mcp_action_events_owner_admin_id_admin_users_id_fk" FOREIGN KEY ("owner_admin_id") REFERENCES "public"."admin_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_action_events" ADD CONSTRAINT "mcp_action_events_integration_id_mcp_clients_id_fk" FOREIGN KEY ("integration_id") REFERENCES "public"."mcp_clients"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_actions" ADD CONSTRAINT "mcp_actions_owner_admin_id_admin_users_id_fk" FOREIGN KEY ("owner_admin_id") REFERENCES "public"."admin_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_actions" ADD CONSTRAINT "mcp_actions_integration_id_mcp_clients_id_fk" FOREIGN KEY ("integration_id") REFERENCES "public"."mcp_clients"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_actions" ADD CONSTRAINT "mcp_actions_approval_owner_admin_id_admin_users_id_fk" FOREIGN KEY ("approval_owner_admin_id") REFERENCES "public"."admin_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_action_events_action_time_idx" ON "mcp_action_events" USING btree ("action_id","created_at");--> statement-breakpoint
CREATE INDEX "mcp_action_events_recent_idx" ON "mcp_action_events" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_actions_idempotency_uq" ON "mcp_actions" USING btree ("owner_admin_id","integration_id","capability","idempotency_key");--> statement-breakpoint
CREATE INDEX "mcp_actions_owner_status_created_idx" ON "mcp_actions" USING btree ("owner_admin_id","status","created_at");--> statement-breakpoint
CREATE INDEX "mcp_actions_integration_created_idx" ON "mcp_actions" USING btree ("integration_id","created_at");