ALTER TABLE "guest_order_tokens" DROP CONSTRAINT "guest_order_tokens_ninety_days";--> statement-breakpoint
ALTER TABLE "guest_order_tokens" ALTER COLUMN "expires_at" SET DEFAULT now() + interval '2160 hours';--> statement-breakpoint
ALTER TABLE "guest_order_tokens" ADD CONSTRAINT "guest_order_tokens_ninety_days" CHECK ("guest_order_tokens"."expires_at" = ("guest_order_tokens"."issued_at" at time zone 'UTC' + interval '2160 hours') at time zone 'UTC');--> statement-breakpoint
CREATE FUNCTION set_guest_order_token_expiry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	NEW.expires_at := (NEW.issued_at AT TIME ZONE 'UTC' + INTERVAL '2160 hours') AT TIME ZONE 'UTC';
	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER guest_order_tokens_set_expiry
BEFORE INSERT ON guest_order_tokens
FOR EACH ROW EXECUTE FUNCTION set_guest_order_token_expiry();
