CREATE TABLE customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  display_name varchar(240) NOT NULL,
  email varchar(320) NOT NULL,
  phone varchar(40) NOT NULL,
  whatsapp_number varchar(16),
  normalized_name text,
  normalized_email text,
  normalized_phone varchar(16),
  normalizer_version integer NOT NULL,
  source_order_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT customers_normalizer_version_positive CHECK (normalizer_version > 0),
  CONSTRAINT customers_whatsapp_e164_check CHECK (whatsapp_number IS NULL OR whatsapp_number ~ '^\+[1-9][0-9]{6,14}$'),
  CONSTRAINT customers_source_order_id_orders_id_fk FOREIGN KEY (source_order_id) REFERENCES orders(id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE UNIQUE INDEX customers_source_order_uq ON customers(source_order_id) WHERE source_order_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX customers_normalized_email_idx ON customers(normalized_email);
--> statement-breakpoint
CREATE INDEX customers_normalized_phone_idx ON customers(normalized_phone);
--> statement-breakpoint
CREATE INDEX customers_normalized_name_idx ON customers(normalized_name);
--> statement-breakpoint
ALTER TABLE orders ADD COLUMN customer_id uuid;
--> statement-breakpoint
ALTER TABLE orders ADD CONSTRAINT orders_customer_id_customers_id_fk FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT NOT VALID;
--> statement-breakpoint
ALTER TABLE orders VALIDATE CONSTRAINT orders_customer_id_customers_id_fk;
--> statement-breakpoint
CREATE INDEX orders_customer_created_idx ON orders(customer_id, created_at, id);
