import { AdminHttpError, adminFetch, apiData } from "../client/admin-fetch";

export type BusinessSettings = Readonly<{
  businessName: string;
  supportEmail: string | null;
  supportPhone: string | null;
  whatsappUrl: string | null;
  businessAddress: string | null;
  lowStockThreshold: number;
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
  lowStockThreshold: number;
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
  const supportEmail = values.supportEmail.trim();
  const supportPhone = values.supportPhone.trim();
  const whatsappUrl = values.whatsappUrl.trim();
  if (!values.businessName.trim()) return "Enter a business display name.";
  if (!values.lowStockThreshold.trim()) return "Enter a whole number from 0 to 100,000 for the low-stock warning.";
  const threshold = Number(values.lowStockThreshold);
  if (!Number.isInteger(threshold) || threshold < 0 || threshold > 100000) return "Enter a whole number from 0 to 100,000 for the low-stock warning.";
  if ([values.businessName, values.supportEmail, values.supportPhone, values.whatsappUrl, values.businessAddress].some(hasControlCharacter)) return "Remove control characters from the settings.";
  if (codePointLength(values.businessName.trim()) > 200 || codePointLength(supportEmail) > 320 ||
      codePointLength(supportPhone) > 16 || codePointLength(whatsappUrl) > 2048 || codePointLength(values.businessAddress.trim()) > 500)
    return "A field exceeds its supported length.";
  if (supportEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(supportEmail)) return "Enter a valid support email address.";
  if (supportPhone && !/^\+[1-9]\d{7,14}$/.test(supportPhone)) return "Enter the support phone in international E.164 format.";
  if (whatsappUrl) {
    try {
      const url = new URL(whatsappUrl);
      const safeOrigin = url.protocol === "https:" && !url.username && !url.password && !url.port && !url.hash;
      const wa = safeOrigin && url.hostname === "wa.me" && /^\/[1-9]\d{7,14}$/.test(url.pathname) && !url.search;
      const api = safeOrigin && url.hostname === "api.whatsapp.com" && url.pathname === "/send" && /^[1-9]\d{7,14}$/.test(url.searchParams.get("phone") ?? "") && [...url.searchParams.keys()].length === 1;
      if (!wa && !api) return "Use a supported HTTPS WhatsApp contact link.";
    } catch { return "Enter a valid WhatsApp support URL."; }
  }
  return "";
}

function hasControlCharacter(value: string) {
  return /\p{Cc}/u.test(value);
}

function codePointLength(value: string) { return [...value].length; }
