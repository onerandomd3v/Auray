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

let developmentAdapter: Promise<PolicyAdapter> | undefined;

/** COD-404 owns the authenticated fixed-route BFF. Until it is integrated, production fails closed. */
export async function getPolicyAdapter(): Promise<PolicyAdapter> {
  return getPolicyAdapterForEnvironment(process.env.NODE_ENV, loadDevelopmentAdapter);
}

export async function getPolicyAdapterForEnvironment(
  environment: string | undefined,
  loadDevelopment: () => Promise<PolicyAdapter> = loadDevelopmentAdapter,
): Promise<PolicyAdapter> {
  if (environment !== "development") return unavailablePolicyAdapter;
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
