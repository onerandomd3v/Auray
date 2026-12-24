import { ProductEditorPage } from "../../../../catalogue/product-editor";

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ setup?: string }> }) {
  const { id } = await params;
  const query = await searchParams;
  return <ProductEditorPage productId={id} guided={query.setup === "1"} />;
}
