import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { AdminSignIn } from "../../auth/admin-sign-in";
import { adminCookieNames } from "../../server/admin-bff";
import { getAdminSession } from "../../server/admin-session";

export const dynamic = "force-dynamic";

function safeReturnTo(value: string | string[] | undefined): string {
  const target = Array.isArray(value) ? value[0] : value;
  return target && target.startsWith("/") && !target.startsWith("//") && !target.includes("\\") ? target : "/";
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ returnTo?: string | string[] }> }) {
  const returnTo = safeReturnTo((await searchParams).returnTo);
  if (await getAdminSession()) redirect(returnTo);
  const jar = await cookies();
  const recoveryGrant = jar.get(adminCookieNames.recovery)?.value;
  const recoveryCsrf = jar.get(adminCookieNames.csrf)?.value;
  const resumeRecovery = Boolean(recoveryGrant && /^[A-Za-z0-9_-]{43}$/.test(recoveryGrant) && recoveryCsrf && /^[A-Za-z0-9_-]{43}$/.test(recoveryCsrf));
  return <AdminSignIn resumeRecovery={resumeRecovery} returnTo={returnTo} />;
}
