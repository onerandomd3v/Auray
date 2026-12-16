ALTER TABLE product_categories ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision > 0);
ALTER TABLE products ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision > 0);
ALTER TABLE product_variants ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision > 0);
ALTER TABLE variant_stock ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision > 0);
--> statement-breakpoint
CREATE FUNCTION increment_mcp_write_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.revision := OLD.revision + 1;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER product_categories_revision_before_update BEFORE UPDATE ON product_categories
FOR EACH ROW EXECUTE FUNCTION increment_mcp_write_revision();
--> statement-breakpoint
CREATE TRIGGER products_revision_before_update BEFORE UPDATE ON products
FOR EACH ROW EXECUTE FUNCTION increment_mcp_write_revision();
--> statement-breakpoint
CREATE TRIGGER product_variants_revision_before_update BEFORE UPDATE ON product_variants
FOR EACH ROW EXECUTE FUNCTION increment_mcp_write_revision();
--> statement-breakpoint
CREATE TRIGGER variant_stock_revision_before_update BEFORE UPDATE ON variant_stock
FOR EACH ROW EXECUTE FUNCTION increment_mcp_write_revision();
--> statement-breakpoint
CREATE FUNCTION bump_catalogue_product_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE products SET updated_at = clock_timestamp() WHERE id = OLD.product_id;
    RETURN OLD;
  END IF;
  UPDATE products SET updated_at = clock_timestamp() WHERE id = NEW.product_id;
  IF TG_OP = 'UPDATE' AND OLD.product_id IS DISTINCT FROM NEW.product_id THEN
    UPDATE products SET updated_at = clock_timestamp() WHERE id = OLD.product_id;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER product_variants_bump_product_revision
AFTER INSERT OR UPDATE OR DELETE ON product_variants
FOR EACH ROW EXECUTE FUNCTION bump_catalogue_product_revision();
--> statement-breakpoint
CREATE TRIGGER product_media_bump_product_revision
AFTER INSERT OR UPDATE OR DELETE ON product_media
FOR EACH ROW EXECUTE FUNCTION bump_catalogue_product_revision();
--> statement-breakpoint
CREATE FUNCTION bump_category_revision_for_product_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE product_categories SET updated_at = clock_timestamp() WHERE id = OLD.category_id;
    RETURN OLD;
  END IF;
  UPDATE product_categories SET updated_at = clock_timestamp() WHERE id = NEW.category_id;
  IF TG_OP = 'UPDATE' AND OLD.category_id IS DISTINCT FROM NEW.category_id THEN
    UPDATE product_categories SET updated_at = clock_timestamp() WHERE id = OLD.category_id;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER products_bump_category_revision
AFTER INSERT OR UPDATE OF category_id OR DELETE ON products
FOR EACH ROW EXECUTE FUNCTION bump_category_revision_for_product_assignment();
