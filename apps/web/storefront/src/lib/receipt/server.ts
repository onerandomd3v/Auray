import { api } from "../api";
import type { StorefrontApi } from "../api/types";
import { isGuestAccessToken, isOrderReference, loadGuestOrder, type GuestOrderLoad } from "./access";

/** Resolves a private receipt from its Authorization header without putting the token in an action body or URL. */
export async function loadGuestOrderFromAuthorization(
  reference: unknown,
  authorization: string | null,
  apiFactory: () => StorefrontApi = api,
): Promise<GuestOrderLoad> {
  const match = authorization?.match(/^Bearer ([^\s]+)$/i);
  const token = match?.[1];
  if (!isOrderReference(reference) || !isGuestAccessToken(token)) return { status: "link_invalid" };

  try {
    return await loadGuestOrder(apiFactory(), reference, token);
  } catch {
    return { status: "unavailable" };
  }
}
