import { AdminHttpError, adminFetch, apiData } from "../client/admin-fetch";
import { CatalogueError } from "../catalogue/errors";
import type { CustomerAssociationCorrection, CustomerAssociationCorrectionResult, CustomerCorrectionTargetPage, CustomerDetail, CustomerPage } from "./types";

export interface CustomersAdapter {
  list(page: number, pageSize: number, q: string): Promise<CustomerPage>;
  correctionTargets(page: number, pageSize: number, q: string, excludeCustomerId: string): Promise<CustomerCorrectionTargetPage>;
  detail(id: string, page: number, pageSize: number): Promise<CustomerDetail>;
  correctAssociation(orderReference: string, correction: CustomerAssociationCorrection): Promise<CustomerAssociationCorrectionResult>;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  try { return apiData<T>(await adminFetch(path, init)); }
  catch (error) {
    if (error instanceof AdminHttpError) throw new CatalogueError(error.message, error.code, error.status);
    throw error;
  }
}

export const apiCustomersAdapter: CustomersAdapter = {
  list(page, pageSize, q) {
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (q) params.set("q", q);
    return request(`/api/admin/customers?${params.toString()}`);
  },
  correctionTargets(page, pageSize, q, excludeCustomerId) {
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize), excludeCustomerId });
    if (q) params.set("q", q);
    return request(`/api/admin/customers/correction-targets?${params.toString()}`);
  },
  detail(id, page, pageSize) {
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    return request(`/api/admin/customers/${encodeURIComponent(id)}?${params.toString()}`);
  },
  correctAssociation(orderReference, correction) {
    return request(`/api/admin/orders/${encodeURIComponent(orderReference)}/customer-association/correction`, { method: "POST", body: JSON.stringify(correction) });
  },
};

const unavailable = (): Promise<never> => Promise.reject(new CatalogueError("Customer records are unavailable because the authenticated owner service could not be reached.", "ADMIN_INTEGRATION_UNAVAILABLE", 503));
export const unavailableCustomersAdapter: CustomersAdapter = { list: () => unavailable(), correctionTargets: () => unavailable(), detail: () => unavailable(), correctAssociation: () => unavailable() };
export async function getCustomersAdapter(): Promise<CustomersAdapter> { return typeof window === "undefined" ? unavailableCustomersAdapter : apiCustomersAdapter; }
