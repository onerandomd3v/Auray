"use client";

import { useRef, type FormEvent } from "react";
import { getPhoneRegions } from "@auray/phone-number";
import { deliveryCountries } from "../../lib/checkout/countries";
import { DETAILS_LIMITS, type DetailsDraft, type DetailsErrors, type DetailsField } from "../../lib/checkout/details";
import { Alert } from "../ui/alert";
import { ArrowDisc, Button } from "../ui/button";
import { SelectField, TextField } from "../ui/field";

const NIGERIAN_STATES =
  "Abia,Adamawa,Akwa Ibom,Anambra,Bauchi,Bayelsa,Benue,Borno,Cross River,Delta,Ebonyi,Edo,Ekiti,Enugu,Federal Capital Territory,Gombe,Imo,Jigawa,Kaduna,Kano,Katsina,Kebbi,Kogi,Kwara,Lagos,Nasarawa,Niger,Ogun,Ondo,Osun,Oyo,Plateau,Rivers,Sokoto,Taraba,Yobe,Zamfara".split(",");
const PHONE_REGIONS = getPhoneRegions()
  .map(({ country, callingCode }) => ({
    country,
    callingCode,
    name: new Intl.DisplayNames(["en"], { type: "region" }).of(country) ?? country,
  }))
  .sort((a, b) => a.name.localeCompare(b.name));

const LABELS: Record<DetailsField, string> = {
  name: "Full name",
  email: "Email",
  phone: "Phone number",
  whatsapp: "WhatsApp number",
  orderNote: "Order note",
  line1: "Street address",
  line2: "Apartment, suite or landmark",
  city: "Town or city",
  state: "State or region",
  postalCode: "Postal code",
  country: "Country",
};

type Props = {
  draft: DetailsDraft;
  errors: DetailsErrors;
  showSummary: boolean;
  disabled: boolean;
  onChange: (field: DetailsField, value: string) => void;
  onSameWhatsappChange: (same: boolean) => void;
  onPhoneRegionChange: (region: string) => void;
  /** Returns false when the details are invalid; focus then moves to the error summary. */
  onSubmit: () => boolean;
};

/**
 * Contact and delivery details. Labels are always visible, autocomplete hints let browsers fill the form,
 * and a linked error summary appears above the form after a failed submit.
 */
export function DetailsForm({ draft, errors, showSummary, disabled, onChange, onSameWhatsappChange, onPhoneRegionChange, onSubmit }: Props) {
  const errorFields = (Object.keys(errors) as Array<DetailsField | "policy">).filter((f): f is DetailsField => f !== "policy" && Boolean(errors[f]?.trim()));
  const visibleErrorFields = [...new Set(errorFields.map((f) => f === "whatsapp" && draft.sameWhatsappAsPhone ? "phone" : f))];
  const orderNoteLength = Array.from(draft.orderNote).length;
  const orderNoteError = errors.orderNote?.trim() ? errors.orderNote : undefined;
  const field = (name: DetailsField, extra: Record<string, unknown> = {}) => ({
    id: `checkout-${name}`,
    name,
    label: LABELS[name],
    value: draft[name],
    error: errors[name],
    maxLength: DETAILS_LIMITS[name],
    disabled,
    onChange: (e: { target: { value: string } }) => onChange(name, e.target.value),
    ...extra,
  });
  const summaryRef = useRef<HTMLDivElement>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    // Move focus to the error summary (rendered on this submit) so the problems are read out first.
    if (!onSubmit()) window.setTimeout(() => summaryRef.current?.focus(), 0);
  };

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-10">
      {showSummary && errorFields.length ? (
        <div ref={summaryRef} tabIndex={-1} className="focus:outline-none">
        <Alert tone="danger" title="Please check these details">
          <ul className="flex flex-col gap-1">
            {visibleErrorFields.map((f) => (
              <li key={f}>
                <a href={`#checkout-${f}`} className="link-static text-danger">
                  {LABELS[f]}: {errors[f] ?? (f === "phone" ? errors.whatsapp : undefined)}
                </a>
              </li>
            ))}
          </ul>
        </Alert>
        </div>
      ) : null}

      <fieldset className="flex flex-col gap-6">
        <legend className="mb-6 font-display text-title text-text">Contact</legend>
        <TextField {...field("name", { autoComplete: "name", required: true })} />
        <TextField {...field("email", { type: "email", inputMode: "email", autoComplete: "email", required: true, hint: "For your order confirmation. We won't add you to any mailing list." })} />
        <div className="grid gap-6 sm:grid-cols-[minmax(12rem,0.8fr)_minmax(0,1.2fr)]">
          <SelectField id="checkout-phoneRegion" name="phoneRegion" label="Phone country or region" value={draft.phoneRegion} disabled={disabled} onChange={(event) => onPhoneRegionChange(event.target.value)} hint="Used to interpret a national phone number.">
            {PHONE_REGIONS.map((region) => <option key={region.country} value={region.country}>{region.name} (+{region.callingCode})</option>)}
          </SelectField>
          <TextField {...field("phone", { type: "tel", inputMode: "tel", autoComplete: "tel", required: true, error: errors.phone ?? (draft.sameWhatsappAsPhone ? errors.whatsapp : undefined), hint: "Enter a national number or include +country code." })} />
        </div>
        <label className="flex min-h-11 items-center gap-3 text-small text-text"><input type="checkbox" disabled={disabled} checked={draft.sameWhatsappAsPhone} onChange={(event) => onSameWhatsappChange(event.target.checked)} />Use my phone number for WhatsApp</label>
        {!draft.sameWhatsappAsPhone && <TextField {...field("whatsapp", { type: "tel", inputMode: "tel", autoComplete: "tel", required: true, hint: "Include your country code, for example +234 803 123 4567." })} />}
        <p className="-mt-4 text-caption text-text-muted">Auray may contact you on WhatsApp about your order and delivery.</p>
      </fieldset>

      <fieldset className="flex flex-col gap-3">
        <legend className="sr-only">Order note</legend>
        <label htmlFor="checkout-orderNote" className="font-display text-title text-text">Order note <span className="font-sans text-caption text-text-muted">(optional)</span></label>
        <textarea
          id="checkout-orderNote"
          disabled={disabled}
          value={draft.orderNote}
          onChange={(event) => onChange("orderNote", event.target.value)}
          placeholder="Any special instructions regarding your order or delivery?"
          className="min-h-28 border border-border bg-surface-raised p-3 text-small focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text disabled:cursor-not-allowed disabled:bg-surface-sunken"
          aria-invalid={orderNoteError ? true : undefined}
          aria-describedby={orderNoteError ? "checkout-orderNote-error checkout-orderNote-count" : "checkout-orderNote-count"}
        />
        {orderNoteError ? <p id="checkout-orderNote-error" className="text-caption text-danger">{orderNoteError}</p> : null}
        <p id="checkout-orderNote-count" className={`text-caption ${orderNoteLength > DETAILS_LIMITS.orderNote ? "text-danger" : "text-text-muted"}`}>
          {orderNoteLength}/{DETAILS_LIMITS.orderNote} characters
        </p>
      </fieldset>

      <fieldset className="flex flex-col gap-6">
        <legend className="mb-6 font-display text-title text-text">Delivery address</legend>
        <TextField {...field("line1", { autoComplete: "address-line1", required: true })} />
        <TextField {...field("line2", { autoComplete: "address-line2", optional: true })} />
        <div className="grid gap-6 sm:grid-cols-2">
          <TextField {...field("city", { autoComplete: "address-level2", required: true })} />
          <TextField {...field("state", { autoComplete: "address-level1", required: true, list: draft.country === "NG" ? "ng-states" : undefined })} />
        </div>
        <datalist id="ng-states">
          {NIGERIAN_STATES.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        <div className="grid gap-6 sm:grid-cols-2">
          <TextField {...field("postalCode", { autoComplete: "postal-code", optional: true })} />
          <SelectField {...field("country", { autoComplete: "country", required: true, maxLength: undefined })}>
            {deliveryCountries().map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </SelectField>
        </div>
      </fieldset>

      <Button type="submit" size="lg" disabled={disabled} className="self-start max-sm:w-full">
        Review your order
        <ArrowDisc />
      </Button>
    </form>
  );
}
