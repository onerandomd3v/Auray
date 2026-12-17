ALTER TABLE "mcp_actions" ADD COLUMN "owner_access_generation" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_owner_settings" ADD COLUMN "authorization_generation" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_actions" ADD CONSTRAINT "mcp_actions_owner_access_generation_positive" CHECK ("mcp_actions"."owner_access_generation" > 0);--> statement-breakpoint
ALTER TABLE "mcp_owner_settings" ADD CONSTRAINT "mcp_owner_settings_authorization_generation_positive" CHECK ("mcp_owner_settings"."authorization_generation" > 0);