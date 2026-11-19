"use server";

import { api } from "../../../../lib/api";
import { loadGuestOrder, type GuestOrderLoad } from "../../../../lib/receipt/access";

/**
 * Reads one private order. The token arrives in the POST body (never a URL) and is sent to the API only as a
 * bearer header. Nothing here is logged or cached.
 */
export async function getGuestOrderAction(reference: unknown, token: unknown): Promise<GuestOrderLoad> {
  return loadGuestOrder(api(), reference, token);
}
