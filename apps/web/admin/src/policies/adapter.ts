import { PolicyError } from "./errors";
import type { PolicyAdapter } from "./types";

const unavailable = (): Promise<never> => Promise.reject(new PolicyError(
  "The authenticated policy BFF is not connected.",
  "ADMIN_INTEGRATION_UNAVAILABLE",
  503,
));

export const unavailablePolicyAdapter: PolicyAdapter = {
  async getDraft() { return unavailable(); },
  async getDraftPreview() { return unavailable(); },
  async saveDraft() { return unavailable(); },
  async getCurrent() { return unavailable(); },
  async publish() { return unavailable(); },
  async listHistory() { return unavailable(); },
  async getVersion() { return unavailable(); },
};

const livePolicyAdapter: PolicyAdapter = {
  async getDraft() { return apiData<PolicyDraft | null>(await adminFetch("/api/admin/policies/draft")); },
  async getDraftPreview() { return apiData<PolicyDraft>(await adminFetch("/api/admin/policies/draft/preview")); },
  async saveDraft(content, expectedRevision) {
    return apiData<PolicyDraft>(await adminFetch("/api/admin/policies/draft", { method: "PUT", body: JSON.stringify({ content, expectedRevision }) }));
  },
  async getCurrent() { return apiData<PublishedPolicy | null>(await adminFetch("/api/admin/policies/current")); },
  async publish(input) { return apiData<PublishedPolicy>(await adminFetch("/api/admin/policies/publish", { method: "POST", body: JSON.stringify(input) })); },
  async listHistory(beforeVersion) {
    const query = beforeVersion === undefined ? "" : `?beforeVersion=${encodeURIComponent(String(beforeVersion))}`;
    return apiData<PublishedPolicy[]>(await adminFetch(`/api/admin/policies/history${query}`));
  },
  async getVersion(versionId) { return apiData<PublishedPolicy>(await adminFetch(`/api/admin/policies/history/${encodeURIComponent(versionId)}`)); },
};

import { adminFetch, apiData } from "../client/admin-fetch";
import type { PolicyDraft, PublishedPolicy } from "./types";

let developmentAdapter: Promise<PolicyAdapter> | undefined;

/** The authenticated same-origin BFF is the default; fixtures require explicit development opt-in. */
export async function getPolicyAdapter(): Promise<PolicyAdapter> {
  if (process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_ADMIN_DATA_MODE === "mock" && process.env.NEXT_PUBLIC_ADMIN_E2E !== "1") return loadDevelopmentAdapter();
  return typeof window === "undefined" ? unavailablePolicyAdapter : livePolicyAdapter;
}

export async function getPolicyAdapterForEnvironment(
  environment: string | undefined,
  loadDevelopment: () => Promise<PolicyAdapter> = loadDevelopmentAdapter,
): Promise<PolicyAdapter> {
  if (environment !== "development" || process.env.NEXT_PUBLIC_ADMIN_DATA_MODE !== "mock" || process.env.NEXT_PUBLIC_ADMIN_E2E === "1") return unavailablePolicyAdapter;
  return loadDevelopment();
}

function loadDevelopmentAdapter(): Promise<PolicyAdapter> {
  developmentAdapter ??= import("./mock-adapter").then((module) => module.mockPolicyAdapter).catch((error: unknown) => {
    developmentAdapter = undefined;
    throw error;
  });
  return developmentAdapter;
}

export async function resolvePolicyAdapter(load: () => Promise<PolicyAdapter> = getPolicyAdapter) {
  try { return { adapter: await load(), error: null }; }
  catch (error) { return { adapter: null, error: error ?? new Error("The policy adapter could not be loaded.") }; }
}
