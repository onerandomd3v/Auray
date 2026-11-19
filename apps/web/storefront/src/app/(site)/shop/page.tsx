import type { Metadata } from "next";
import { CatalogueView } from "../../../components/catalogue/catalogue-view";
import { api } from "../../../lib/api";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const { q } = await searchParams;
  const term = Array.isArray(q) ? q[0] : q;
  // Search result pages are not indexed; the collection page is.
  return term ? { title: `Search: ${term.slice(0, 60)}`, robots: { index: false, follow: true } } : { title: "Shop all" };
}

export default async function ShopPage({ searchParams }: Props) {
  const categories = await api().listCategories();
  return <CatalogueView basePath="/shop" title="The collection" categories={categories.data} searchParams={await searchParams} />;
}
