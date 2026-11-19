import { CatalogueError } from "../catalogue/errors";

/** Maps API failures to a small, safe set of user-facing messages. Never echo server text. */
export function orderApiErrorMessage(error: unknown, action: "read" | "correction" = "read"): string {
  const code = error instanceof CatalogueError ? error.code : readString(error, "code");
  const status = error instanceof CatalogueError ? error.status : readStatus(error);

  if (code === "ADMIN_INTEGRATION_UNAVAILABLE") {
    return "Order management is unavailable until the authenticated owner order service is connected.";
  }
  if (status === 401 || status === 403) {
    return "Your owner session could not be verified. Sign in again before viewing or changing order details.";
  }
  if (status === 404) return "This order is no longer available. Return to the order list and try again.";
  if (status === 409) return "This order changed while you were working. Refresh it before trying again.";
  if (status === 429) return "Too many requests. Wait a moment, then try again.";

  return action === "correction"
    ? "The correction could not be saved. Your entered values are still here; review them and try again."
    : "Orders could not be loaded. Please try again.";
}

function readString(value: unknown, key: string): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const result = (value as Record<string, unknown>)[key];
  return typeof result === "string" ? result : undefined;
}

function readStatus(value: unknown): number | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as { status?: unknown; statusCode?: unknown; response?: { status?: unknown } };
  for (const status of [candidate.status, candidate.statusCode, candidate.response?.status]) {
    if (typeof status === "number") return status;
  }
  return undefined;
}
