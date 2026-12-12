CREATE TABLE "product_media_orphans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"media_id" uuid,
	"product_id" uuid,
	"storage_key" text NOT NULL,
	"upload_protocol" varchar(16) NOT NULL,
	"state" varchar(24) DEFAULT 'uploading' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" varchar(120),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fenced_at" timestamp with time zone,
	CONSTRAINT "product_media_orphans_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "product_media_orphans_state_check" CHECK ("product_media_orphans"."state" in ('uploading', 'pending', 'fenced', 'manual_review')),
	CONSTRAINT "product_media_orphans_protocol_check" CHECK ("product_media_orphans"."upload_protocol" in ('legacy', 'conditional'))
);
--> statement-breakpoint
ALTER TABLE "product_media" ADD COLUMN "upload_protocol" varchar(16) DEFAULT 'legacy' NOT NULL;--> statement-breakpoint
CREATE INDEX "product_media_orphans_reconcile_idx" ON "product_media_orphans" USING btree ("state","created_at");--> statement-breakpoint
ALTER TABLE "product_media" ADD CONSTRAINT "product_media_upload_protocol_check" CHECK ("product_media"."upload_protocol" in ('legacy', 'conditional'));
--> statement-breakpoint
INSERT INTO "product_media_orphans" ("media_id", "product_id", "storage_key", "upload_protocol", "state", "last_error")
SELECT "id", "product_id", "storage_key", 'legacy', 'manual_review', 'LEGACY_UPLOAD_PROTOCOL'
FROM "product_media" WHERE "storage_state" IN ('uploading', 'deleting')
ON CONFLICT ("storage_key") DO NOTHING;
