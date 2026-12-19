CREATE TABLE "customer_order_access" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identity_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"grant_source" varchar(24) NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"source_guest_token_id" uuid,
	CONSTRAINT "customer_order_access_source_provenance_check" CHECK (("customer_order_access"."grant_source" = 'verified_checkout' and "customer_order_access"."source_guest_token_id" is null) or ("customer_order_access"."grant_source" = 'guest_claim' and "customer_order_access"."source_guest_token_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "customer_order_access" ADD CONSTRAINT "customer_order_access_identity_id_customer_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."customer_identities"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_order_access" ADD CONSTRAINT "customer_order_access_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "guest_order_tokens_id_order_id_uq" ON "guest_order_tokens" USING btree ("id","order_id");--> statement-breakpoint
ALTER TABLE "customer_order_access" ADD CONSTRAINT "customer_order_access_source_guest_token_order_fk" FOREIGN KEY ("source_guest_token_id","order_id") REFERENCES "public"."guest_order_tokens"("id","order_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_order_access_active_order_uq" ON "customer_order_access" USING btree ("order_id") WHERE "customer_order_access"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "customer_order_access_identity_active_idx" ON "customer_order_access" USING btree ("identity_id","revoked_at","order_id");--> statement-breakpoint
CREATE INDEX "customer_order_access_order_idx" ON "customer_order_access" USING btree ("order_id");
--> statement-breakpoint
CREATE FUNCTION auray_customer_order_access_lifecycle() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.identity_id IS DISTINCT FROM OLD.identity_id
       OR NEW.order_id IS DISTINCT FROM OLD.order_id
       OR NEW.grant_source IS DISTINCT FROM OLD.grant_source
       OR NEW.granted_at IS DISTINCT FROM OLD.granted_at
       OR NEW.source_guest_token_id IS DISTINCT FROM OLD.source_guest_token_id
       OR OLD.revoked_at IS NOT NULL
       OR NEW.revoked_at IS NULL THEN
      RAISE EXCEPTION 'customer order access grants are immutable except for one-way revocation';
    END IF;
    INSERT INTO audit_events(action,entity_type,entity_id,details)
      VALUES('customer_order_access.revoked','customer_order_access',OLD.id::text,
        jsonb_build_object('grantSource',OLD.grant_source));
  ELSIF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'customer order access grants must be retained';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER customer_order_access_lifecycle
BEFORE UPDATE OR DELETE ON "customer_order_access"
FOR EACH ROW EXECUTE FUNCTION auray_customer_order_access_lifecycle();
