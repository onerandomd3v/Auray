ALTER TABLE "store_settings" ADD COLUMN "whatsapp_url" varchar(2048);--> statement-breakpoint
ALTER TABLE "store_settings" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "store_settings" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "store_settings" ADD CONSTRAINT "store_settings_version_positive" CHECK ("store_settings"."version" > 0);--> statement-breakpoint
ALTER TABLE "store_settings" ADD CONSTRAINT "store_settings_business_name_nonempty" CHECK (length(btrim("store_settings"."business_name")) > 0) NOT VALID;
