CREATE FUNCTION auray_reject_order_policy_snapshot_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'order policy snapshots are immutable' USING ERRCODE = '55000';
  END IF;

  IF NEW.accepted_policy_version_id IS DISTINCT FROM OLD.accepted_policy_version_id
     OR NEW.accepted_policy_content IS DISTINCT FROM OLD.accepted_policy_content
     OR NEW.policy_accepted_at IS DISTINCT FROM OLD.policy_accepted_at THEN
    RAISE EXCEPTION 'order policy snapshots are immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER orders_policy_snapshot_immutable
BEFORE UPDATE OR DELETE ON orders
FOR EACH ROW EXECUTE FUNCTION auray_reject_order_policy_snapshot_mutation();
