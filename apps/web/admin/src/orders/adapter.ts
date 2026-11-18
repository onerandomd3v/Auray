import { CatalogueError } from "../catalogue/errors";
import type { GuestDetailsCorrection, OrderPage, OrderQuery, OrderRecord } from "./types";

export interface OrdersAdapter {
  listOrders(query: OrderQuery): Promise<OrderPage>;
  getOrder(reference: string): Promise<OrderRecord>;
  correctGuestDetails(reference: string, correction: GuestDetailsCorrection): Promise<OrderRecord>;
}

const unavailable = (): Promise<never> => Promise.reject(new CatalogueError(
  "Order management is unavailable until COD-404 provides an authenticated owner order API.",
  "ADMIN_INTEGRATION_UNAVAILABLE",
  503,
));

export const unavailableOrdersAdapter: OrdersAdapter = {
  async listOrders() { return unavailable(); },
  async getOrder() { return unavailable(); },
  async correctGuestDetails() { return unavailable(); },
};

let developmentAdapter: Promise<OrdersAdapter> | undefined;

/** Production stays closed until the owner session and admin order contract are verified. */
export async function getOrdersAdapter(): Promise<OrdersAdapter> {
  if (process.env.NODE_ENV !== "development") return unavailableOrdersAdapter;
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
