import "server-only";
import { cookies } from "next/headers";
import { adminCookieNames } from "./admin-bff";
import { sessionRoute } from "./admin-auth-routes";
import { parseOwnerSessionPayload, type OwnerSession } from "./admin-session-contract";

export type { OwnerSession } from "./admin-session-contract";

export async function getAdminSession(): Promise<OwnerSession | null> {
  const jar = await cookies();
  const token = jar.get(adminCookieNames.session)?.value;
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const publicOrigin = process.env.ADMIN_PUBLIC_ORIGIN;
  if (!publicOrigin) return null;
  const request = new Request(`${publicOrigin}/api/admin/auth/session`, {
    method: "GET",
    headers: { cookie: `${adminCookieNames.session}=${encodeURIComponent(token)}` },
  });
  try {
    const response = await sessionRoute(request);
    if (!response.ok) return null;
    return parseOwnerSessionPayload(await response.json());
  } catch {
    return null;
  }
}
