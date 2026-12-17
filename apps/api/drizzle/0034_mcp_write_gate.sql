ALTER TABLE "mcp_actions" ADD COLUMN "write_gate_generation" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_actions" ALTER COLUMN "write_gate_generation" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "mcp_owner_settings" ADD COLUMN "writes_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_owner_settings" ADD COLUMN "write_generation" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_actions" ADD CONSTRAINT "mcp_actions_write_gate_generation_positive" CHECK ("mcp_actions"."write_gate_generation" > 0);--> statement-breakpoint
ALTER TABLE "mcp_owner_settings" ADD CONSTRAINT "mcp_owner_settings_write_generation_positive" CHECK ("mcp_owner_settings"."write_generation" > 0);
