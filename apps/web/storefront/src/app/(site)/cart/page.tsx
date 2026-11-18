import type { Metadata } from "next";
import { BagView } from "../../../components/cart/bag-view";
import { PageHeader } from "../../../components/layout/page-header";

export const metadata: Metadata = { title: "Your bag", robots: { index: false } };

/** The guest bag (COD-398). Lines live in the browser; prices and stock come from the API on every view. */
export default function CartPage() {
  return (
    <div className="mx-auto max-w-page px-5 pb-32 sm:px-8 lg:px-12">
      <PageHeader align="editorial" eyebrow="Bag" title="Your bag" />
      <BagView />
    </div>
  );
}
