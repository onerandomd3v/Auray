-- Synthetic records only. Apply after current Drizzle migrations to a disposable database.
BEGIN;

INSERT INTO product_categories (id, slug, name, sort_order, is_active)
VALUES ('11111111-1111-4111-8111-111111111111', 'restore-drill-category', 'Synthetic Category', 1, true);

INSERT INTO products (id, category_id, slug, name, description, status, published_at)
VALUES (
  '22222222-2222-4222-8222-222222222222',
  '11111111-1111-4111-8111-111111111111',
  'restore-drill-garment',
  'Synthetic Garment',
  'Synthetic backup and restore drill record; not a real product.',
  'published',
  '2026-11-20T00:00:00Z'
);

INSERT INTO product_variants (id, product_id, sku, size, color, price_kobo, is_active)
VALUES
  ('33333333-3333-4333-8333-333333333331', '22222222-2222-4222-8222-222222222222', 'RESTORE-SYN-M-BLK', 'M', 'Black', 6000, true),
  ('33333333-3333-4333-8333-333333333332', '22222222-2222-4222-8222-222222222222', 'RESTORE-SYN-L-BLK', 'L', 'Black', 3000, true);

INSERT INTO variant_stock (variant_id, on_hand, reserved)
VALUES
  ('33333333-3333-4333-8333-333333333331', 8, 0),
  ('33333333-3333-4333-8333-333333333332', 4, 1);

INSERT INTO policy_versions (id, version_number, content, content_sha256, published_at)
VALUES (
  '44444444-4444-4444-8444-444444444444',
  1,
  'Synthetic restore policy: delivery outside website; no production terms.',
  '1f8fe9f850d70f0b2fc2c944ef06bb4e0a7cfcd510d32301794d984939b8aba2',
  '2026-11-20T00:00:00Z'
);

INSERT INTO active_policy (id, policy_version_id, activated_at)
VALUES (1, '44444444-4444-4444-8444-444444444444', '2026-11-20T00:00:00Z');

INSERT INTO checkout_attempts (id, idempotency_key, status, policy_version_id, product_total_kobo, created_at, expires_at, completed_at)
VALUES
  ('55555555-5555-4555-8555-555555555551', 'synthetic-drill-paid-checkout', 'ordered', '44444444-4444-4444-8444-444444444444', 12000, '2026-11-20T00:01:00Z', '2026-11-20T01:00:00Z', '2026-11-20T00:02:00Z'),
  ('55555555-5555-4555-8555-555555555552', 'synthetic-drill-pending-checkout', 'ordered', '44444444-4444-4444-8444-444444444444', 3000, '2026-11-20T00:03:00Z', '2026-11-20T01:03:00Z', '2026-11-20T00:04:00Z');

INSERT INTO orders (
  id, checkout_attempt_id, order_reference, order_status, fulfilment_status,
  customer_name, customer_email, customer_phone, delivery_address, product_total_kobo,
  accepted_policy_version_id, accepted_policy_content, policy_accepted_at, created_at, updated_at
)
VALUES
  (
    '66666666-6666-4666-8666-666666666661', '55555555-5555-4555-8555-555555555551', 'RESTORE-SYN-PAID',
    'paid', 'processing', 'Synthetic Restore Customer', 'synthetic-paid@example.invalid', '+234000000001',
    '{"line1":"Synthetic address","city":"Test City","state":"Test State","country":"NG"}'::jsonb,
    12000, '44444444-4444-4444-8444-444444444444',
    'Synthetic restore policy: delivery outside website; no production terms.',
    '2026-11-20T00:01:30Z', '2026-11-20T00:02:00Z', '2026-11-20T00:02:00Z'
  ),
  (
    '66666666-6666-4666-8666-666666666662', '55555555-5555-4555-8555-555555555552', 'RESTORE-SYN-PENDING',
    'pending_payment', 'unfulfilled', 'Synthetic Restore Customer', 'synthetic-pending@example.invalid', '+234000000002',
    '{"line1":"Synthetic address","city":"Test City","state":"Test State","country":"NG"}'::jsonb,
    3000, '44444444-4444-4444-8444-444444444444',
    'Synthetic restore policy: delivery outside website; no production terms.',
    '2026-11-20T00:03:30Z', '2026-11-20T00:04:00Z', '2026-11-20T00:04:00Z'
  );

INSERT INTO order_items (
  id, order_id, product_id, variant_id, product_name_snapshot, sku_snapshot,
  size_snapshot, color_snapshot, unit_price_kobo, quantity, line_total_kobo
)
VALUES
  ('77777777-7777-4777-8777-777777777771', '66666666-6666-4666-8666-666666666661', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333331', 'Synthetic Garment', 'RESTORE-SYN-M-BLK', 'M', 'Black', 6000, 2, 12000),
  ('77777777-7777-4777-8777-777777777772', '66666666-6666-4666-8666-666666666662', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333332', 'Synthetic Garment', 'RESTORE-SYN-L-BLK', 'L', 'Black', 3000, 1, 3000);

INSERT INTO stock_reservations (
  id, checkout_attempt_id, order_id, variant_id, quantity, status, consumed_at
)
VALUES (
  '88888888-8888-4888-8888-888888888881', '55555555-5555-4555-8555-555555555551',
  '66666666-6666-4666-8666-666666666661', '33333333-3333-4333-8333-333333333331', 2, 'consumed', '2026-11-20T00:02:00Z'
), (
  '88888888-8888-4888-8888-888888888882', '55555555-5555-4555-8555-555555555552',
  '66666666-6666-4666-8666-666666666662', '33333333-3333-4333-8333-333333333332', 1, 'active', NULL
);

INSERT INTO payment_attempts (
  id, order_id, idempotency_key, provider, status, amount_kobo, order_currency,
  provider_amount, provider_amount_paid, provider_currency, provider_amount_unit,
  provider_reference, provider_session_id, initiated_at, confirmed_at
)
VALUES
  (
    '99999999-9999-4999-8999-999999999991', '66666666-6666-4666-8666-666666666661',
    'synthetic-drill-paid-payment', 'bachs', 'succeeded', 12000, 'NGN',
    '12000', '12000', 'NGN', 'kobo', 'RESTORE-SYN-PAYMENT', 'RESTORE-SYN-SESSION',
    '2026-11-20T00:02:00Z', '2026-11-20T00:02:30Z'
  ),
  (
    '99999999-9999-4999-8999-999999999992', '66666666-6666-4666-8666-666666666662',
    'synthetic-drill-pending-payment', 'bachs', 'pending', 3000, 'NGN',
    '3000', NULL, 'NGN', 'kobo', 'RESTORE-SYN-PENDING-PAYMENT', 'RESTORE-SYN-PENDING-SESSION',
    '2026-11-20T00:04:00Z', NULL
  );

INSERT INTO provider_webhook_events (
  id, payment_attempt_id, provider_session_id, provider_charge_id, provider_order_reference,
  provider, provider_event_id, event_type, payload_sha256, signature_verified_at,
  received_at, processed_at, processing_status
)
VALUES
  (
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', '99999999-9999-4999-8999-999999999991',
    'RESTORE-SYN-SESSION', 'RESTORE-SYN-CHARGE', 'RESTORE-SYN-PAID', 'bachs',
    'restore-drill-category-event-paid', 'payment.succeeded', repeat('a', 64),
    '2026-11-20T00:02:30Z', '2026-11-20T00:02:30Z', '2026-11-20T00:02:31Z', 'processed'
  ),
  (
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2', '99999999-9999-4999-8999-999999999992',
    'RESTORE-SYN-PENDING-SESSION', NULL, 'RESTORE-SYN-PENDING', 'bachs',
    'restore-drill-category-event-pending', 'payment.pending', repeat('b', 64),
    NULL, '2026-11-20T00:04:30Z', NULL, 'received'
  );

INSERT INTO payment_events (id, payment_attempt_id, webhook_event_id, event_type, previous_status, next_status, details, recorded_at)
VALUES
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1', '99999999-9999-4999-8999-999999999991', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'payment.succeeded', 'pending', 'succeeded', '{"synthetic":true,"amountKobo":12000,"currency":"NGN"}'::jsonb, '2026-11-20T00:02:31Z'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2', '99999999-9999-4999-8999-999999999992', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2', 'payment.pending', 'created', 'pending', '{"synthetic":true,"amountKobo":3000,"currency":"NGN"}'::jsonb, '2026-11-20T00:04:31Z');

INSERT INTO delivery_quotes (id, order_id, quoted_amount_kobo, currency, status, notes, quoted_at, accepted_at)
VALUES
  ('cccccccc-cccc-4ccc-8ccc-ccccccccccc1', '66666666-6666-4666-8666-666666666661', 150000, 'NGN', 'accepted', 'Synthetic delivery quote; settled outside website.', '2026-11-20T00:05:00Z', '2026-11-20T00:06:00Z'),
  ('cccccccc-cccc-4ccc-8ccc-ccccccccccc2', '66666666-6666-4666-8666-666666666662', 90000, 'NGN', 'quoted', 'Synthetic pending delivery quote.', '2026-11-20T00:07:00Z', NULL);

INSERT INTO delivery_payment_events (id, order_id, quote_id, status, notes, recorded_at)
VALUES (
  'dddddddd-dddd-4ddd-8ddd-ddddddddddd1',
  '66666666-6666-4666-8666-666666666661',
  'cccccccc-cccc-4ccc-8ccc-ccccccccccc1',
  'paid',
  'Synthetic manual delivery-payment record; delivery payment occurred outside website.',
  '2026-11-20T00:08:00Z'
);

INSERT INTO audit_events (id, action, entity_type, entity_id, details, occurred_at)
VALUES
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', 'synthetic.order.payment_confirmed', 'order', 'RESTORE-SYN-PAID', '{"synthetic":true,"amountKobo":12000}'::jsonb, '2026-11-20T00:02:31Z'),
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2', 'synthetic.delivery_payment_recorded', 'order', 'RESTORE-SYN-PAID', '{"synthetic":true,"status":"paid"}'::jsonb, '2026-11-20T00:08:00Z');

INSERT INTO email_outbox (
  id, idempotency_key, event_type, recipient, payload, status, attempt_count,
  available_at, delivered_at, delivery_status, created_at, updated_at
)
VALUES
  ('ffffffff-ffff-4fff-8fff-fffffffffff1', 'synthetic-drill-paid-receipt', 'order.paid', 'synthetic-paid@example.invalid', '{"synthetic":true,"orderReference":"RESTORE-SYN-PAID"}'::jsonb, 'sent', 1, '2026-11-20T00:02:31Z', '2026-11-20T00:02:32Z', 'sent', '2026-11-20T00:02:31Z', '2026-11-20T00:02:32Z'),
  ('ffffffff-ffff-4fff-8fff-fffffffffff2', 'synthetic-drill-pending-receipt', 'order.created', 'synthetic-pending@example.invalid', '{"synthetic":true,"orderReference":"RESTORE-SYN-PENDING"}'::jsonb, 'pending', 0, '2026-11-20T00:04:01Z', NULL, 'queued', '2026-11-20T00:04:01Z', '2026-11-20T00:04:01Z');

COMMIT;
