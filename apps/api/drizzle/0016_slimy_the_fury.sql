DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM refund_attempts
    WHERE provider_charge_id IS NOT NULL AND status IN ('requested','pending','ambiguous','succeeded')
    GROUP BY provider,provider_charge_id HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'refund migration found multiple active refunds for one provider charge';
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX "refund_attempts_one_active_per_charge_uq" ON "refund_attempts" USING btree ("provider","provider_charge_id") WHERE "refund_attempts"."provider_charge_id" is not null and "refund_attempts"."status" in ('requested', 'pending', 'ambiguous', 'succeeded');
