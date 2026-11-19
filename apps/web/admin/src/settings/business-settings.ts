import { AdminHttpError, adminFetch, apiData } from "../client/admin-fetch";

export type BusinessSettings = Readonly<{
  businessName: string;
  supportEmail: string | null;
  supportPhone: string | null;
  whatsappUrl: string | null;
  businessAddress: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}>;

export type BusinessSettingsInput = Readonly<{
  expectedVersion: number | null;
  businessName: string;
  supportEmail: string | null;
  supportPhone: string | null;
  whatsappUrl: string | null;
  businessAddress: string | null;
}>;

export interface BusinessSettingsAdapter {
  get(): Promise<BusinessSettings | null>;
  save(input: BusinessSettingsInput): Promise<BusinessSettings>;
}

export const businessSettingsAdapter: BusinessSettingsAdapter = {
  async get() {
    return apiData<BusinessSettings | null>(await adminFetch("/api/admin/settings/business"));
  },
  async save(input) {
    return apiData<BusinessSettings>(await adminFetch("/api/admin/settings/business", { method: "PUT", body: JSON.stringify(input) }));
  },
};

export function settingsErrorMessage(error: unknown) {
  if (error instanceof AdminHttpError && error.status === 409) return "These settings changed in another session. Reload the latest values before saving again.";
  if (error instanceof AdminHttpError && error.status === 422) return "Some values need attention. Review the fields and try again.";
  if (error instanceof AdminHttpError && error.status === 401) return "Your owner session expired. Sign in again to continue.";
  return "Settings could not be saved. Your edits are still here. Check your connection and try again.";
}

export function validateBusinessSettings(values: Readonly<Record<keyof Omit<BusinessSettingsInput, "expectedVersion">, string>>) {
  if (!values.businessName.trim()) return "Enter a business display name.";
  if ([values.businessName, values.supportEmail, values.supportPhone, values.whatsappUrl, values.businessAddress].some(hasControlCharacter)) return "Remove control characters from the settings.";
  if ([...values.businessName.trim()].length > 200 || values.businessAddress.length > 500 || values.supportEmail.length > 320) return "A field exceeds its supported length.";
  if (values.supportEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.supportEmail.trim())) return "Enter a valid support email address.";
  if (values.supportPhone && !/^\+[1-9]\d{7,14}$/.test(values.supportPhone.trim())) return "Enter the support phone in international E.164 format.";
  if (values.whatsappUrl) {
    try {
      const url = new URL(values.whatsappUrl.trim());
      const wa = url.protocol === "https:" && url.hostname === "wa.me" && /^\/[1-9]\d{7,14}$/.test(url.pathname) && !url.search && !url.hash;
      const api = url.protocol === "https:" && url.hostname === "api.whatsapp.com" && url.pathname === "/send" && /^[1-9]\d{7,14}$/.test(url.searchParams.get("phone") ?? "") && [...url.searchParams.keys()].length === 1 && !url.hash;
      if (!wa && !api) return "Use a supported HTTPS WhatsApp contact link.";
    } catch { return "Enter a valid WhatsApp support URL."; }
  }
  return "";
}

function hasControlCharacter(value: string) {
  return [...value].some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code <= 0x1f || code === 0x7f;
  });
}
