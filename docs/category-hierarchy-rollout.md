# Category hierarchy rollout

Products created or reassigned after this release must use a subcategory. Existing products whose `category_id` points directly to a primary category are preserved; the application does not infer a subcategory or move them automatically.

## Before and after deployment

1. Take the normal verified database backup before deployment and apply the reviewed application migration through the approved deployment procedure.
2. Count and review existing primary-category assignments with this read-only query:

   ```sql
   select c.id as primary_category_id, c.name as primary_category,
          count(p.id)::integer as product_count,
          array_agg(p.name order by p.name) filter (where p.id is not null) as products
   from product_categories c
   left join products p on p.category_id = c.id
   where c.parent_id is null
   group by c.id, c.name
   order by c.sort_order, c.name;
   ```

3. Keep each existing assignment unchanged while the owner decides which subcategory is correct. The Admin product editor continues to allow editing other fields on these legacy products and labels the existing primary assignment. The owner can assign a specific subcategory when that mapping is known.
4. Review archived legacy products before republishing. The API requires a subcategory for a new publish transition; change the category to the owner-selected subcategory first.
5. Rerun the query and confirm any remaining direct assignments are understood. Do not bulk-update `products.category_id`, choose the first subcategory, or infer a mapping from names or slugs.

The validation is enforced on writes, so a gradual owner-reviewed transition is supported without a destructive data migration. Primary category pages continue to include products assigned directly to that primary category until the owner moves them.
