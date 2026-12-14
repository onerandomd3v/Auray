import { CustomerDetailPage } from "../../../../customers/customer-detail-page";

export default async function Page({ params }: { params: Promise<{ customerId: string }> }) {
  const { customerId } = await params;
  return <CustomerDetailPage customerId={customerId} />;
}
