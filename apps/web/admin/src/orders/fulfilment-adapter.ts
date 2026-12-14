import { CatalogueError } from "../catalogue/errors";
import { adminFetch, apiData } from "../client/admin-fetch";
import type { FulfilmentQueuePage, FulfilmentQueueStatus } from "./types";

export interface FulfilmentQueueAdapter { list(status: FulfilmentQueueStatus, page: number, pageSize: number): Promise<FulfilmentQueuePage> }
const unavailable = () => Promise.reject(new CatalogueError("The authenticated fulfilment queue is unavailable.", "ADMIN_INTEGRATION_UNAVAILABLE", 503));
export const unavailableFulfilmentAdapter: FulfilmentQueueAdapter = { async list() { return unavailable(); } };
export const apiFulfilmentAdapter: FulfilmentQueueAdapter = {
  async list(status, page, pageSize) {
    const params = new URLSearchParams({ status, page: String(page), pageSize: String(pageSize) });
    return apiData<FulfilmentQueuePage>(await adminFetch(`/api/admin/orders/fulfilment-queue?${params}`));
  },
};
export async function getFulfilmentAdapter(): Promise<FulfilmentQueueAdapter> { return typeof window === "undefined" ? unavailableFulfilmentAdapter : apiFulfilmentAdapter; }
