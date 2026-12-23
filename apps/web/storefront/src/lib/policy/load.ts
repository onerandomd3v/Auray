import { ApiError } from "../api/errors";
import type { Policy, StorefrontApi } from "../api/types";
import { isDisplayablePolicy } from "./bundle";

export type PolicyLoad =
  /** The active, immutable published version. The only text the storefront ever shows. */
  | { status: "published"; policy: Policy }
  /** The API has no published version yet (404). Never fall back to draft or static copy. */
  | { status: "none" }
  /** The API could not be reached or failed. */
  | { status: "unavailable" };

export async function loadCurrentPolicy(api: StorefrontApi): Promise<PolicyLoad> {
  try {
    const policy = await api.getCurrentPolicy();
    if (!isDisplayablePolicy(policy)) return { status: "unavailable" };
    return { status: "published", policy };
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.code === "NOT_FOUND")) return { status: "none" };
    return { status: "unavailable" };
  }
}

/** "1 November 2026", fixed to Lagos time so every render agrees. */
export function formatPublishedDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-NG", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Lagos" }).format(date);
}
