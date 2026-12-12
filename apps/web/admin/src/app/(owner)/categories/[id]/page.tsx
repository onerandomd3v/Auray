import { PrimaryCategoryPage } from "../../../../catalogue/categories-page";

type PageProps = Readonly<{ params: Promise<Readonly<{ id: string }>> }>;

export default async function Page({ params }: PageProps) {
  const { id } = await params;
  return <PrimaryCategoryPage primaryCategoryId={id} />;
}
