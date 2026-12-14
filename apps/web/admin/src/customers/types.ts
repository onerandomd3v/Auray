export type CustomerSummary = Readonly<{
  id: string;
  displayName: string;
  email: string;
  phone: string;
  whatsappNumber: string | null;
  firstOrderAt: string | null;
  mostRecentOrderAt: string | null;
  orderCount: number;
  paidOrderCount: number;
  returningCustomer: boolean;
  netProductSpendKobo: string;
  currency: "NGN";
  reportingTimezone: "Africa/Lagos";
}>;

export type CustomerPage = Readonly<{ data: CustomerSummary[]; total: number; page: number; pageSize: number }>;
export type CustomerCorrectionTarget = Readonly<Pick<CustomerSummary, "id" | "displayName" | "email" | "phone" | "whatsappNumber">>;
export type CustomerCorrectionTargetPage = Readonly<{ data: CustomerCorrectionTarget[]; total: number; page: number; pageSize: number }>;
export type CustomerOrder = Readonly<{
  orderReference: string;
  createdAt: string;
  orderStatus: string;
  productPaymentStatus: string;
  fulfilmentStatus: string;
  productTotalKobo: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  customerWhatsapp: string | null;
}>;
export type CustomerDetail = CustomerSummary & Readonly<{
  orders: CustomerOrder[];
  orderHistory: { total: number; page: number; pageSize: number };
}>;
export type CustomerAssociationCorrection = Readonly<{
  expectedCustomerId: string | null;
  targetCustomerId?: string;
  action?: "create_separate_profile";
  reasonCode: "INCORRECT_ASSOCIATION" | "SHARED_CONTACT" | "CUSTOMER_REQUEST" | "OPERATOR_REVIEW";
}>;
export type CustomerAssociationCorrectionResult = Readonly<{ orderReference: string; previousCustomerId: string | null; customerId: string }>;
