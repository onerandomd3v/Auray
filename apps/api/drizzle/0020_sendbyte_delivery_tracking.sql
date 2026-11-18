ALTER TABLE "email_outbox" ADD COLUMN "provider_message_id" varchar(200);--> statement-breakpoint
ALTER TABLE "email_outbox" ADD COLUMN "delivery_status" varchar(24) DEFAULT 'queued' NOT NULL;
--> statement-breakpoint
CREATE INDEX "email_outbox_provider_message_idx" ON "email_outbox" USING btree ("provider_message_id") WHERE "email_outbox"."provider_message_id" is not null;
--> statement-breakpoint
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_delivery_status_check" CHECK ("email_outbox"."delivery_status" in ('queued', 'sent', 'delivered', 'bounced', 'complained', 'deferred'));
