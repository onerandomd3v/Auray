import { BusinessSettingsPage } from "../../../settings/business-settings-page";
import { getAdminSession } from "../../../server/admin-session";

export default async function Page() {
  const session = await getAdminSession();
  return <BusinessSettingsPage loginEmail={session?.email ?? ""} />;
}
