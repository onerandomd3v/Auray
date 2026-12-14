CREATE OR REPLACE FUNCTION auray_enqueue_order_email() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  owner_email varchar(320);
  purchased_item_count integer;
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

      SELECT email INTO owner_email FROM admin_users WHERE id=1;
      IF owner_email IS NOT NULL THEN
        SELECT coalesce(sum(quantity),0)::integer INTO purchased_item_count
          FROM order_items WHERE order_id=NEW.id;
        INSERT INTO email_outbox (idempotency_key,event_type,recipient,payload)
        VALUES ('cod477:owner-order-paid:' || NEW.id,'admin_order.paid',owner_email,
          jsonb_build_object('orderId',NEW.id,'orderReference',NEW.order_reference,
            'customerName',NEW.customer_name,'productTotalKobo',NEW.product_total_kobo::text,
            'purchasedItemCount',purchased_item_count,'orderDate',NEW.created_at))
        ON CONFLICT (idempotency_key) DO NOTHING;
      END IF;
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
