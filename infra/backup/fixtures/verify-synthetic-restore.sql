-- Assertions for the synthetic backup restore drill. Fail on any changed financial or policy snapshot.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations) THEN
    RAISE EXCEPTION 'Drizzle migration history is missing';
  END IF;
  IF (SELECT count(*) FROM product_categories WHERE slug = 'restore-drill-category') <> 1 THEN
    RAISE EXCEPTION 'Synthetic product category did not survive restore';
  END IF;
  IF (SELECT count(*) FROM product_variants WHERE sku LIKE 'RESTORE-SYN-%') <> 2 THEN
    RAISE EXCEPTION 'Synthetic product variants did not survive restore';
  END IF;
  IF (SELECT count(*) FROM orders WHERE order_reference LIKE 'RESTORE-SYN-%') <> 2 THEN
    RAISE EXCEPTION 'Synthetic orders did not survive restore';
  END IF;
  IF (SELECT count(*) FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.order_reference LIKE 'RESTORE-SYN-%') <> 2 THEN
    RAISE EXCEPTION 'Synthetic order items or order references did not survive restore';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM orders o
    JOIN payment_attempts p ON p.order_id = o.id
    JOIN payment_events e ON e.payment_attempt_id = p.id
    JOIN provider_webhook_events w ON w.id = e.webhook_event_id
    WHERE o.order_reference = 'RESTORE-SYN-PAID'
      AND o.order_status = 'paid'
      AND p.status = 'succeeded'
      AND p.provider_amount = '12000'
      AND p.provider_amount_paid = '12000'
      AND p.provider_currency = 'NGN'
      AND w.processing_status = 'processed'
      AND w.signature_verified_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Paid order and payment evidence were not preserved';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM orders o
    JOIN payment_attempts p ON p.order_id = o.id
    JOIN stock_reservations r ON r.order_id = o.id
    WHERE o.order_reference = 'RESTORE-SYN-PENDING'
      AND o.order_status = 'pending_payment'
      AND p.status = 'pending'
      AND r.status = 'active'
      AND r.quantity = 1
  ) THEN
    RAISE EXCEPTION 'Pending payment and active inventory reservation were not preserved';
  END IF;
  IF EXISTS (
    SELECT 1 FROM variant_stock s
    LEFT JOIN LATERAL (
      SELECT coalesce(sum(r.quantity), 0)::integer AS reserved
      FROM stock_reservations r
      WHERE r.variant_id = s.variant_id AND r.status = 'active'
    ) r ON true
    WHERE s.on_hand < s.reserved OR s.reserved <> r.reserved
  ) THEN
    RAISE EXCEPTION 'Inventory quantities no longer agree with active reservations';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM active_policy a JOIN policy_versions p ON p.id = a.policy_version_id
    WHERE p.version_number = 1
      AND p.content_sha256 = '1f8fe9f850d70f0b2fc2c944ef06bb4e0a7cfcd510d32301794d984939b8aba2'
      AND p.content = 'Synthetic restore policy: delivery outside website; no production terms.'
  ) THEN
    RAISE EXCEPTION 'Published policy content or hash changed';
  END IF;
  IF EXISTS (
    SELECT 1 FROM orders o JOIN policy_versions p ON p.id = o.accepted_policy_version_id
    WHERE o.order_reference LIKE 'RESTORE-SYN-%'
      AND (o.accepted_policy_content <> p.content OR o.accepted_policy_version_id <> p.id)
  ) THEN
    RAISE EXCEPTION 'Order policy acceptance snapshot changed';
  END IF;
  IF (SELECT count(*) FROM delivery_quotes q JOIN orders o ON o.id = q.order_id WHERE o.order_reference LIKE 'RESTORE-SYN-%') <> 2
     OR (SELECT count(*) FROM delivery_payment_events e JOIN orders o ON o.id = e.order_id WHERE o.order_reference LIKE 'RESTORE-SYN-%' AND e.status = 'paid') <> 1 THEN
    RAISE EXCEPTION 'Delivery quote or manual delivery-payment history was not preserved';
  END IF;
  IF (SELECT count(*) FROM audit_events WHERE entity_id LIKE 'RESTORE-SYN-%') <> 2 THEN
    RAISE EXCEPTION 'Audit history was not preserved';
  END IF;
  IF (SELECT count(*) FROM email_outbox WHERE idempotency_key LIKE 'synthetic-drill-%') <> 2 THEN
    RAISE EXCEPTION 'Transactional email outbox was not preserved';
  END IF;
END $$;

SELECT json_build_object(
  'migrations', (SELECT count(*) FROM drizzle.__drizzle_migrations),
  'categories', (SELECT count(*) FROM product_categories WHERE slug = 'restore-drill-category'),
  'products', (SELECT count(*) FROM products WHERE slug = 'restore-drill-garment'),
  'variants', (SELECT count(*) FROM product_variants WHERE sku LIKE 'RESTORE-SYN-%'),
  'stock_rows', (SELECT count(*) FROM variant_stock s JOIN product_variants v ON v.id = s.variant_id WHERE v.sku LIKE 'RESTORE-SYN-%'),
  'policies', (SELECT count(*) FROM policy_versions WHERE version_number = 1 AND content_sha256 = '1f8fe9f850d70f0b2fc2c944ef06bb4e0a7cfcd510d32301794d984939b8aba2'),
  'orders', (SELECT count(*) FROM orders WHERE order_reference LIKE 'RESTORE-SYN-%'),
  'order_items', (SELECT count(*) FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.order_reference LIKE 'RESTORE-SYN-%'),
  'reservations', (SELECT count(*) FROM stock_reservations r JOIN orders o ON o.id = r.order_id WHERE o.order_reference LIKE 'RESTORE-SYN-%'),
  'payment_attempts', (SELECT count(*) FROM payment_attempts p JOIN orders o ON o.id = p.order_id WHERE o.order_reference LIKE 'RESTORE-SYN-%'),
  'payment_events', (SELECT count(*) FROM payment_events e JOIN payment_attempts p ON p.id = e.payment_attempt_id JOIN orders o ON o.id = p.order_id WHERE o.order_reference LIKE 'RESTORE-SYN-%'),
  'webhook_events', (SELECT count(*) FROM provider_webhook_events w JOIN payment_attempts p ON p.id = w.payment_attempt_id JOIN orders o ON o.id = p.order_id WHERE o.order_reference LIKE 'RESTORE-SYN-%'),
  'delivery_quotes', (SELECT count(*) FROM delivery_quotes q JOIN orders o ON o.id = q.order_id WHERE o.order_reference LIKE 'RESTORE-SYN-%'),
  'delivery_payment_events', (SELECT count(*) FROM delivery_payment_events e JOIN orders o ON o.id = e.order_id WHERE o.order_reference LIKE 'RESTORE-SYN-%'),
  'audit_events', (SELECT count(*) FROM audit_events WHERE entity_id LIKE 'RESTORE-SYN-%'),
  'email_outbox', (SELECT count(*) FROM email_outbox WHERE idempotency_key LIKE 'synthetic-drill-%')
) AS recovered_record_counts;
