ALTER TABLE "email_outbox" ADD COLUMN "provider_message_id" varchar(200);--> statement-breakpoint
ALTER TABLE "email_outbox" ADD COLUMN "delivery_status" varchar(24) DEFAULT 'queued' NOT NULL;
--> statement-breakpoint
CREATE INDEX "email_outbox_provider_message_idx" ON "email_outbox" USING btree ("provider_message_id") WHERE "email_outbox"."provider_message_id" is not null;
--> statement-breakpoint
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_delivery_status_check" CHECK ("email_outbox"."delivery_status" in ('queued', 'sent', 'delivered', 'bounced', 'complained', 'deferred'));
--> statement-breakpoint
CREATE FUNCTION auray_enqueue_order_email() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO email_outbox (idempotency_key,event_type,recipient,payload)
    VALUES ('cod409:order-created:' || NEW.id,'guest_order.created',NEW.customer_email,
      jsonb_build_object('orderId',NEW.id,'orderReference',NEW.order_reference,'orderStatus',NEW.order_status,
        'fulfilmentStatus',NEW.fulfilment_status,'productTotalKobo',NEW.product_total_kobo::text))
    ON CONFLICT (idempotency_key) DO NOTHING;
    RETURN NEW;
  END IF;

  IF NEW.order_status IS DISTINCT FROM OLD.order_status THEN
    IF NEW.order_status = 'paid' THEN
      INSERT INTO email_outbox (idempotency_key,event_type,recipient,payload)
      VALUES ('cod409:order-paid:' || NEW.id,'guest_order.paid',NEW.customer_email,
        jsonb_build_object('orderId',NEW.id,'orderReference',NEW.order_reference,'orderStatus',NEW.order_status,
          'fulfilmentStatus',NEW.fulfilment_status,'productTotalKobo',NEW.product_total_kobo::text))
      ON CONFLICT (idempotency_key) DO NOTHING;
    ELSE
      INSERT INTO email_outbox (idempotency_key,event_type,recipient,payload)
      VALUES ('cod409:order-status:' || NEW.id || ':' || NEW.order_status || ':' || NEW.fulfilment_status,
        'guest_order.status',NEW.customer_email,
        jsonb_build_object('orderId',NEW.id,'orderReference',NEW.order_reference,'orderStatus',NEW.order_status,
          'fulfilmentStatus',NEW.fulfilment_status,'productTotalKobo',NEW.product_total_kobo::text))
      ON CONFLICT (idempotency_key) DO NOTHING;
    END IF;
  END IF;

  IF NEW.fulfilment_status IS DISTINCT FROM OLD.fulfilment_status THEN
    INSERT INTO email_outbox (idempotency_key,event_type,recipient,payload)
    VALUES ('cod409:fulfilment-status:' || NEW.id || ':' || NEW.fulfilment_status,
      'guest_order.status',NEW.customer_email,
      jsonb_build_object('orderId',NEW.id,'orderReference',NEW.order_reference,'orderStatus',NEW.order_status,
        'fulfilmentStatus',NEW.fulfilment_status,'productTotalKobo',NEW.product_total_kobo::text))
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER orders_enqueue_email AFTER INSERT OR UPDATE ON orders
  FOR EACH ROW EXECUTE FUNCTION auray_enqueue_order_email();
