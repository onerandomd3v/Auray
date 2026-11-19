import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CatalogueView } from "../../../../components/catalogue/catalogue-view";
import { api } from "../../../../lib/api";

type Props = {
  params: Promise<{ category: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { category: slug } = await params;
  const categories = await api().listCategories();
  const category = categories.data.find((c) => c.slug === slug);
  return category ? { title: category.name, description: category.description ?? undefined } : { title: "Not found" };
}

export default async function CategoryPage({ params, searchParams }: Props) {
  const { category: slug } = await params;
  const categories = await api().listCategories();
  const category = categories.data.find((c) => c.slug === slug);
  if (!category) notFound();
  return (
    <CatalogueView
      basePath={`/shop/${category.slug}`}
      title={category.name}
      description={category.description}
      category={category}
      categories={categories.data}
      searchParams={await searchParams}
    />
  );
}
