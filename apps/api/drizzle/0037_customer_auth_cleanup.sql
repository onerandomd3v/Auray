CREATE INDEX "email_outbox_customer_auth_cleanup_idx" ON "email_outbox" USING btree ("created_at") WHERE "email_outbox"."event_type" = 'customer.auth.otp';--> statement-breakpoint
CREATE OR REPLACE FUNCTION auray_customer_auth_delivery_event_retention() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND current_setting('auray.customer_auth_retention', true) = 'on'
     AND EXISTS (
       SELECT 1 FROM email_outbox
        WHERE id = OLD.outbox_id
          AND event_type = 'customer.auth.otp'
          AND created_at <= clock_timestamp() - interval '30 days'
          AND OLD.received_at <= clock_timestamp() - interval '30 days'
     ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'email_delivery_events rows are append-only';
END;
$$;
--> statement-breakpoint
DROP TRIGGER email_delivery_events_append_only ON email_delivery_events;
--> statement-breakpoint
CREATE TRIGGER email_delivery_events_append_only BEFORE UPDATE OR DELETE ON email_delivery_events FOR EACH ROW EXECUTE FUNCTION auray_customer_auth_delivery_event_retention();
