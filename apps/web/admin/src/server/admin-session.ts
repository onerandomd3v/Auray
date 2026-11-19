import "server-only";
import { cookies } from "next/headers";
import { adminCookieNames } from "./admin-bff";
import { sessionRoute } from "./admin-auth-routes";

export type OwnerSession = Readonly<{ ownerId: 1; email: string }>;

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
    const payload: unknown = await response.json();
    if (typeof payload !== "object" || payload === null) return null;
    const data = (payload as Record<string, unknown>).data;
    if (typeof data !== "object" || data === null) return null;
    const owner = data as Record<string, unknown>;
    return owner.ownerId === 1 && typeof owner.email === "string" ? { ownerId: 1, email: owner.email } : null;
  } catch {
    return null;
  }
}
