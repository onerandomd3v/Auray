import { AdminAccountRecovery } from "../../auth/admin-account-recovery";

export const dynamic = "force-dynamic";
export const metadata = { referrer: "no-referrer" };

export default function VerifyEmailPage() { return <AdminAccountRecovery flow="verify-email" />; }
