import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHeader } from "../../../../components/layout/page-header";
import { CategoryTabs } from "../../../../components/catalogue/category-tabs";
import { ProductGrid } from "../../../../components/catalogue/product-grid";
import { api } from "../../../../lib/api";

type Params = { params: Promise<{ category: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { category: slug } = await params;
  const categories = await api().listCategories();
  return { title: categories.data.find((c) => c.slug === slug)?.name ?? "Not found" };
}

export default async function CategoryPage({ params }: Params) {
  const { category: slug } = await params;
  const categories = await api().listCategories();
  const category = categories.data.find((c) => c.slug === slug);
  if (!category) notFound();
  const products = await api().listProducts({ category: category.slug });
  return (
    <div className="mx-auto max-w-page px-5 pb-32 sm:px-8 lg:px-12">
      <PageHeader title={category.name} description={category.description ?? `${products.data.length} pieces`} />
      <CategoryTabs categories={categories.data} current={category.slug} />
      <div className="pt-10">
        <ProductGrid products={products.data} />
      </div>
    </div>
  );
}
