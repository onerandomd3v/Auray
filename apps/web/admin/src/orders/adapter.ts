import { CatalogueError } from "../catalogue/errors";
import type { GuestDetailsCorrection, OrderPage, OrderQuery, OrderRecord } from "./types";
import { adminFetch, apiData } from "../client/admin-fetch";

export interface OrdersAdapter {
  readonly canCorrectGuestDetails?: boolean;
  listOrders(query: OrderQuery): Promise<OrderPage>;
  getOrder(reference: string): Promise<OrderRecord>;
  correctGuestDetails(reference: string, correction: GuestDetailsCorrection): Promise<OrderRecord>;
}

const unavailable = (): Promise<never> => Promise.reject(new CatalogueError(
  "Order management is unavailable because the authenticated owner order service could not be reached.",
  "ADMIN_INTEGRATION_UNAVAILABLE",
  503,
));

export const unavailableOrdersAdapter: OrdersAdapter = {
  async listOrders() { return unavailable(); },
  async getOrder() { return unavailable(); },
  async correctGuestDetails() { return unavailable(); },
};

export const apiOrdersAdapter: OrdersAdapter = {
  canCorrectGuestDetails: false,
  async listOrders(query: OrderQuery) {
    const params = new URLSearchParams({ page: String(query.page), pageSize: String(query.pageSize) });
    if (query.q) params.set("q", query.q);
    if (query.orderStatus) params.set("orderStatus", query.orderStatus);
    if (query.productPaymentStatus) params.set("productPaymentStatus", query.productPaymentStatus);
    return apiData<OrderPage>(await adminFetch(`/api/admin/orders?${params.toString()}`));
  },
  async getOrder(reference: string) {
    return apiData<OrderRecord>(await adminFetch(`/api/admin/orders/${encodeURIComponent(reference)}`));
  },
  async correctGuestDetails() {
    throw new CatalogueError("Guest detail correction is unavailable until an authorized backend contract exists.", "ADMIN_ORDER_CORRECTION_UNAVAILABLE", 503);
  },
};

let developmentAdapter: Promise<OrdersAdapter> | undefined;

/** The authenticated same-origin order BFF is the default; fixtures require explicit development opt-in. */
export async function getOrdersAdapter(): Promise<OrdersAdapter> {
  if (process.env.NODE_ENV !== "development" || process.env.NEXT_PUBLIC_ADMIN_DATA_MODE !== "mock" || process.env.NEXT_PUBLIC_ADMIN_E2E === "1") return apiOrdersAdapter;
  developmentAdapter ??= import("./mock-adapter").then((module) => module.mockOrdersAdapter).catch((error: unknown) => {
    developmentAdapter = undefined;
    throw error;
  });
  return developmentAdapter;
}

export async function resolveOrdersAdapter(load: () => Promise<OrdersAdapter> = getOrdersAdapter) {
  try { return { adapter: await load(), error: null }; }
  catch (error) { return { adapter: null, error: error ?? new Error("The order adapter could not be loaded.") }; }
}
