import { isGuestAccessToken, isOrderReference, type GuestOrderLoad } from "./access";

const unavailable = (): GuestOrderLoad => ({ status: "unavailable" });

/**
 * Reads a private order through the same-origin route. The bearer stays in a header and is never a
 * Server Action argument, URL value, or browser-persistent value.
 */
export async function requestGuestOrder(
  reference: unknown,
  token: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<GuestOrderLoad> {
  if (!isOrderReference(reference)) return { status: "link_invalid" };
  if (token !== null && token !== undefined && !isGuestAccessToken(token)) return { status: "link_invalid" };

  try {
    const headers: HeadersInit = token ? { Authorization: `Bearer ${token}` } : {};
    const response = await fetchImpl(`/api/receipt/${encodeURIComponent(reference)}`, {
      method: "GET",
      headers,
      cache: "no-store",
      credentials: "same-origin",
      referrerPolicy: "no-referrer",
    });
    if (!response.ok) return unavailable();

    const value: unknown = await response.json().catch(() => null);
    if (typeof value !== "object" || value === null || !("status" in value)) return unavailable();

    if (value.status === "link_invalid") return { status: "link_invalid" };
    if (value.status === "unavailable") return { status: "unavailable" };
    if (
      value.status === "rate_limited" &&
      "retryAfterSeconds" in value &&
      (value.retryAfterSeconds === null || (typeof value.retryAfterSeconds === "number" && Number.isFinite(value.retryAfterSeconds)))
    ) {
      return value as GuestOrderLoad;
    }
    if (
      value.status === "ok" &&
      "order" in value &&
      typeof value.order === "object" &&
      value.order !== null &&
      "orderReference" in value.order &&
      value.order.orderReference === reference
    ) {
      return value as GuestOrderLoad;
    }
    return unavailable();
  } catch {
    return unavailable();
  }
}

export async function refreshReceipt(
  reference: unknown,
  token: unknown,
  onLoad: (load: GuestOrderLoad) => void,
  onRefreshing: (refreshing: boolean) => void,
  request: typeof requestGuestOrder = requestGuestOrder,
): Promise<void> {
  onRefreshing(true);
  try {
    onLoad(await request(reference, token));
  } catch {
    onLoad(unavailable());
  } finally {
    onRefreshing(false);
  }
}
