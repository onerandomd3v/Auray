ALTER TABLE orders
  ADD COLUMN customer_whatsapp varchar(16),
  ADD COLUMN customer_order_note varchar(500);

ALTER TABLE orders
  ADD CONSTRAINT orders_customer_whatsapp_e164_check
    CHECK (customer_whatsapp IS NULL OR customer_whatsapp ~ '^\+[1-9][0-9]{6,14}$');
