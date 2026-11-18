import type { Metadata } from "next";
import { PageHeader } from "../../../components/layout/page-header";
import { CategoryTabs } from "../../../components/catalogue/category-tabs";
import { ProductGrid } from "../../../components/catalogue/product-grid";
import { api } from "../../../lib/api";

export const metadata: Metadata = { title: "Shop all" };

export default async function ShopPage() {
  const [categories, products] = await Promise.all([api().listCategories(), api().listProducts({ sort: "newest" })]);
  return (
    <div className="mx-auto max-w-page px-5 pb-32 sm:px-8 lg:px-12">
      <PageHeader title="The collection" description={`${products.data.length} pieces`} />
      <CategoryTabs categories={categories.data} />
      <div className="pt-10">
        <ProductGrid products={products.data} />
      </div>
    </div>
  );
}
