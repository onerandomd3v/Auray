import { redirect } from "next/navigation";
import { AdminSignIn } from "../../auth/admin-sign-in";
import { getAdminSession } from "../../server/admin-session";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  if (await getAdminSession()) redirect("/");
  return <AdminSignIn />;
}
