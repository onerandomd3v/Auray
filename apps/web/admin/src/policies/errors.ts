export class PolicyError extends Error {
  constructor(message: string, readonly code: string, readonly status = 500) {
    super(message);
    this.name = "PolicyError";
  }
}

export function isPolicyConflict(error: unknown): boolean {
  const status = readStatus(error);
  return status === 409;
}

/** Keep private API text, IDs, and credentials out of owner-facing error messages. */
export function policyApiErrorMessage(error: unknown, action: "load" | "save" | "preview" | "publish" | "history" = "load"): string {
  const code = readString(error, "code");
  const status = readStatus(error);

  if (code === "ADMIN_INTEGRATION_UNAVAILABLE") {
    return "Policy management is unavailable until the authenticated owner service is connected.";
  }
  if (status === 401 || status === 403) {
    return "Your owner session could not be verified. Sign in again before managing policies.";
  }
  if (code === "POLICY_DRAFT_STALE") {
    return "This draft changed in another session. Load the latest saved draft before continuing.";
  }
  if (code === "POLICY_ACTIVE_VERSION_STALE") {
    return "The active published version changed. Load the latest policy data before publishing.";
  }
  if (code === "POLICY_PREVIEW_STALE") {
    return "The saved draft changed while its preview was loading. Reload policy data before continuing.";
  }
  if (code === "POLICY_REVIEW_STALE") {
    return "The draft or active version changed after review. Load the latest policy data, then review publication again.";
  }
  if (code === "POLICY_DRAFT_UNCHANGED") {
    return "This draft matches the active version. Save a policy change before publishing.";
  }
  if (code === "PROVISIONAL_POLICY_DATABASE_CLEANUP_REQUIRED") {
    return "This database contains a provisional policy record. Follow the documented policy database cleanup procedure before publishing the first official collection.";
  }
  if (code === "ACTIVE_POLICY_NOT_FOUND") {
    return "No policy version is active yet. Save your complete policy draft, review its preview, and publish the initial version from this page.";
  }
  if (code === "POLICY_DRAFT_NOT_FOUND" && action === "preview") {
    return "Save a draft before opening its saved preview.";
  }
  if (status === 404 && action === "history") return "That published version could not be found. Refresh the version history and try again.";
  if (status === 409) return "Policy data changed while you were working. Load the latest data before trying again.";
  if (status === 422) return "Review the policy text and correct the fields that need attention.";
  if (status === 429) return "Too many policy requests. Wait a moment, then try again.";
  if (action === "save") return "The draft could not be saved. Your text is still here; try again.";
  if (action === "publish") return "The version could not be published. The confirmation is still open; you can retry.";
  if (action === "preview") return "The saved preview could not be loaded. Try again.";
  if (action === "history") return "Published versions could not be loaded. Try again.";
  return "Policy management could not be loaded. Try again.";
}

function readString(value: unknown, key: string): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = (value as Record<string, unknown>)[key];
  return typeof candidate === "string" ? candidate : undefined;
}

function readStatus(value: unknown): number | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as { status?: unknown; statusCode?: unknown; response?: { status?: unknown } };
  for (const status of [candidate.status, candidate.statusCode, candidate.response?.status]) {
    if (typeof status === "number") return status;
  }
  return undefined;
}
