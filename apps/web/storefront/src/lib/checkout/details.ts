import type { GuestDetails } from "../api/types";
import { normalizePhoneNumber } from "@auray/phone-number";

/** Form field names for the guest details step. */
export type DetailsField = "name" | "email" | "phone" | "whatsapp" | "orderNote" | "line1" | "line2" | "city" | "state" | "postalCode" | "country";
export type DetailsErrors = Partial<Record<DetailsField | "policy", string>>;
export type DetailsDraft = Record<DetailsField, string> & { sameWhatsappAsPhone: boolean; phoneRegion: string };

export const EMPTY_DETAILS: DetailsDraft = { name: "", email: "", phone: "", whatsapp: "", sameWhatsappAsPhone: true, phoneRegion: "NG", orderNote: "", line1: "", line2: "", city: "", state: "", postalCode: "", country: "NG" };

/** Contract limits (docs/api/public-commerce.openapi.json → GuestDetails, DeliveryAddress). */
export const DETAILS_LIMITS: Record<DetailsField, number> = {
  name: 240,
  email: 320,
  phone: 40,
  whatsapp: 40,
  orderNote: 500,
  line1: 240,
  line2: 240,
  city: 120,
  state: 120,
  postalCode: 24,
  country: 2,
};

// Use the first dot after the initial domain character so the separator cannot be retried.
const EMAIL = /^[^\s@]+@[^\s@][^\s@.]*\.[^\s@]+$/;
const COUNTRY = /^[A-Z]{2}$/;

/**
 * Validates and normalises the guest details. Runs in the browser for instant feedback and again on the
 * server before anything reaches the API, which validates a third time. Unknown keys are ignored.
 */
export function validateDetails(input: unknown, options: { requireState?: boolean } = {}): { details: GuestDetails | null; errors: DetailsErrors } {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const v = (field: DetailsField) => (typeof raw[field] === "string" ? (raw[field] as string).replace(/\s+/g, " ").trim() : "");
  const errors: DetailsErrors = {};
  const sameWhatsappAsPhone = raw.sameWhatsappAsPhone !== false && raw.sameWhatsappAsPhone !== "false";
  const draft = Object.fromEntries((Object.keys(DETAILS_LIMITS) as DetailsField[]).map((f) => [f, v(f)])) as unknown as DetailsDraft;
  draft.orderNote = typeof raw.orderNote === "string" ? raw.orderNote.trim() : "";
  draft.phoneRegion = typeof raw.phoneRegion === "string" ? raw.phoneRegion : "NG";
  draft.sameWhatsappAsPhone = sameWhatsappAsPhone;
  if (sameWhatsappAsPhone) draft.whatsapp = draft.phone;
  const emailSeparator = draft.email.lastIndexOf("@");
  if (emailSeparator > 0 && emailSeparator < draft.email.length - 1) {
    draft.email = `${draft.email.slice(0, emailSeparator)}@${draft.email.slice(emailSeparator + 1).toLowerCase()}`;
  }
  draft.country = draft.country.toUpperCase();

  if (!draft.name) errors.name = "Enter your full name.";
  if (!draft.email) errors.email = "Enter your email address.";
  else if (draft.email.length > DETAILS_LIMITS.email) errors.email = `Use ${DETAILS_LIMITS.email} characters or fewer.`;
  else if (!EMAIL.test(draft.email)) errors.email = "Enter an email address like name@example.com.";
  const digits = draft.phone.replace(/\D/g, "");
  if (!draft.phone) errors.phone = "Enter a phone number we can reach you on.";
  else if (digits.length < 5 || /[^\d\s+()-]/.test(draft.phone)) errors.phone = "Enter a valid phone number, for example 0803 123 4567.";
  const whatsappValue = draft.sameWhatsappAsPhone ? draft.phone : draft.whatsapp;
  const normalizedWhatsapp = normalizeWhatsapp(whatsappValue, draft.phoneRegion);
  if (!whatsappValue) {
    const field = draft.sameWhatsappAsPhone ? "phone" : "whatsapp";
    errors[field] = field === "phone" ? "Enter a phone number we can reach you on." : "Enter a WhatsApp number.";
  } else if (!normalizedWhatsapp) {
    const field = draft.sameWhatsappAsPhone ? "phone" : "whatsapp";
    errors[field] = "Enter a valid phone number with its country code or select the country for the national number.";
  }
  if (!draft.line1) errors.line1 = "Enter your street address.";
  if (!draft.city) errors.city = "Enter your town or city.";
  if (!draft.state && options.requireState !== false) errors.state = "Enter your state or region.";
  if (!COUNTRY.test(draft.country)) errors.country = "Choose a country.";

  for (const [field, max] of Object.entries(DETAILS_LIMITS) as Array<[DetailsField, number]>) {
    const length = field === "orderNote" ? Array.from(draft[field]).length : draft[field].length;
    if (length > max && !errors[field]) errors[field] = `Use ${max} characters or fewer.`;
  }

  if (Object.keys(errors).length) return { details: null, errors };
  return {
    details: {
      name: draft.name,
      email: draft.email,
      phone: draft.phone,
      whatsapp: normalizedWhatsapp!,
      phoneRegion: draft.phoneRegion,
      orderNote: draft.orderNote.trim() || null,
      deliveryAddress: {
        line1: draft.line1,
        line2: draft.line2 || null,
        city: draft.city,
        state: draft.state,
        postalCode: draft.postalCode || null,
        country: draft.country,
      },
    },
    errors,
  };
}

function normalizeWhatsapp(value: string, explicitRegion: string): string | null {
  return normalizePhoneNumber(value, explicitRegion);
}

/** Maps an API field-error path (for example `customer.deliveryAddress.line1`) to a form field. */
export function fieldForPath(path: string): DetailsField | "policy" | null {
  if (path === "policyAccepted" || path === "acceptedPolicyVersionId") return "policy";
  const last = path.split(".").pop() ?? "";
  return last in DETAILS_LIMITS ? (last as DetailsField) : null;
}

/** Retain a retry key only when toggling the shortcut leaves the normalized WhatsApp payload unchanged. */
export function retryKeyAfterSameWhatsappChange(key: string | null, draft: DetailsDraft, sameWhatsappAsPhone: boolean): string | null {
  const before = normalizeWhatsapp(draft.sameWhatsappAsPhone ? draft.phone : draft.whatsapp, draft.phoneRegion);
  const after = normalizeWhatsapp(sameWhatsappAsPhone ? draft.phone : draft.whatsapp, draft.phoneRegion);
  return before === after ? key : null;
}
