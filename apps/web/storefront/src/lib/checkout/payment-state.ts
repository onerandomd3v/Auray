import type { GuestOrder } from "../api/types";

/**
 * What the payment return page shows, derived only from the private order the API returns.
 * Query parameters on the return URL are never read: a browser return is not proof of payment.
 */
export type PaymentState =
  /** Bachs confirmed the payment and the API verified it. */
  | "paid"
  /** Waiting for the API to confirm (the customer may still be on Bachs, or confirmation is in flight). */
  | "confirming"
  /** The attempt failed or was cancelled. */
  | "not_completed"
  /** Needs a person: underpaid, disputed or on hold. */
  | "review";

export function paymentState(order: Pick<GuestOrder, "productPayment">): PaymentState {
  switch (order.productPayment.status) {
    case "succeeded":
      return "paid";
    case "created":
    case "pending":
      return "confirming";
    case "failed":
    case "cancelled":
      return "not_completed";
    default:
      return "review";
  }
}

/** Polling schedule while confirming: quick at first, then slower, for about two minutes in total. */
export function pollDelayMs(attempt: number): number | null {
  if (attempt < 10) return 2000;
  if (attempt < 25) return 5000;
  return null;
}
