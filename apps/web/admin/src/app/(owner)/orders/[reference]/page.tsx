import { OrderDetailPage } from "../../../../orders/order-detail-page";

export default async function Page({ params }: { params: Promise<{ reference: string }> }) {
  const { reference } = await params;
  return <OrderDetailPage reference={reference} />;
}
