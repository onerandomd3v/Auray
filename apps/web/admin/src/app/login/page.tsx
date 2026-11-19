import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { AdminSignIn } from "../../auth/admin-sign-in";
import { adminCookieNames } from "../../server/admin-bff";
import { getAdminSession } from "../../server/admin-session";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  if (await getAdminSession()) redirect("/");
  const jar = await cookies();
  const recoveryGrant = jar.get(adminCookieNames.recovery)?.value;
  const recoveryCsrf = jar.get(adminCookieNames.csrf)?.value;
  const resumeRecovery = Boolean(recoveryGrant && /^[A-Za-z0-9_-]{43}$/.test(recoveryGrant) && recoveryCsrf && /^[A-Za-z0-9_-]{43}$/.test(recoveryCsrf));
  return <AdminSignIn resumeRecovery={resumeRecovery} />;
}
