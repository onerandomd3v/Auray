import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PublishedPolicyDocument } from "../../../../components/policy/published-policy-document";
import { POLICY_DOCUMENTS } from "../../../../lib/policy/bundle";
import { api } from "../../../../lib/api";
import { loadCurrentPolicy } from "../../../../lib/policy/load";

type Params = { params: Promise<{ slug: string }> };

export const dynamicParams = false;

export function generateStaticParams() {
  return POLICY_DOCUMENTS.map(({ slug }) => ({ slug }));
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  const document = POLICY_DOCUMENTS.find((entry) => entry.slug === slug);
  if (!document) return { title: "Policy not found" };
  return {
    title: document.title,
    description: document.description,
    alternates: { canonical: `/policies/${document.slug}` },
  };
}

export default async function PolicyPage({ params }: Params) {
  const { slug } = await params;
  if (!POLICY_DOCUMENTS.some((document) => document.slug === slug)) notFound();
  const storefront = api();
  const [load, store] = await Promise.all([
    loadCurrentPolicy(storefront),
    storefront.getStoreInfo().catch(() => null),
  ]);
  return <div className="mx-auto max-w-page px-5 pb-32 sm:px-8 lg:px-12 print:px-0 print:pb-0">
    <PublishedPolicyDocument load={load} slug={slug} store={store} />
  </div>;
}
