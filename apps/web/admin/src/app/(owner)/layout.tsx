import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { getAdminSession } from "../../server/admin-session";
import { authorizeOwnerContent } from "../../server/owner-route-guard";
import type { OwnerSession } from "../../server/admin-session-contract";

export const dynamic = "force-dynamic";

export async function requireOwnerSession(children: ReactNode, loadSession: () => Promise<OwnerSession | null> = getAdminSession): Promise<ReactNode> {
  return authorizeOwnerContent(children, loadSession, () => redirect("/login"));
}

export default function OwnerLayout({ children }: { children: ReactNode }) {
  return requireOwnerSession(children);
}
