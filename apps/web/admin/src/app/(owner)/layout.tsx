import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { getAdminSession } from "../../server/admin-session";

export const dynamic = "force-dynamic";

export default async function OwnerLayout({ children }: { children: ReactNode }) {
  if (process.env.NODE_ENV !== "development" && !await getAdminSession()) redirect("/login");
  return children;
}
