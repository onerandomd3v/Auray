import { CatalogueError } from "../../../src/catalogue/errors";
import { mockOrders } from "./mock-fixtures";
import type { GuestDetailsCorrection } from "../../../src/orders/types";
import type { OrdersAdapter } from "../../../src/orders/adapter";

export const mockOrdersAdapter: OrdersAdapter = {
  async listOrders(query) {
    const search = query.q?.trim().toLocaleLowerCase() ?? "";
    const rows = mockOrders.filter((order) => (!search || `${order.orderReference} ${order.customer.name} ${order.customer.email}`.toLocaleLowerCase().includes(search))
      && (!query.orderStatus || order.orderStatus === query.orderStatus)
      && (!query.productPaymentStatus || order.productPaymentStatus === query.productPaymentStatus));
    const start = (query.page - 1) * query.pageSize;
    return { data: rows.slice(start, start + query.pageSize), total: rows.length };
  },
  async getOrder(reference) {
    const order = mockOrders.find((entry) => entry.orderReference === reference);
    if (!order) throw new CatalogueError("Order was not found.", "NOT_FOUND", 404);
    return order;
  },
  async correctGuestDetails(reference, correction: GuestDetailsCorrection) {
    const index = mockOrders.findIndex((entry) => entry.orderReference === reference);
    if (index < 0) throw new CatalogueError("Order was not found.", "NOT_FOUND", 404);
    const current = mockOrders[index]!;
    const updated = {
      ...current,
      customer: { ...correction.customer },
      deliveryAddress: { ...correction.deliveryAddress },
      history: [...current.history, {
        id: `evt-correction-${current.history.length + 1}`,
        at: new Date().toISOString(),
        kind: "details_corrected" as const,
        summary: "Guest contact and delivery details corrected",
        reasonCode: correction.reasonCode,
      }],
    };
    mockOrders[index] = updated;
    return updated;
  },
};
