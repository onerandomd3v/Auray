import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import headwrap from "@auray/brand/images/placeholders/editorial-headwrap-warm.webp";
import agbada from "@auray/brand/images/placeholders/menswear-agbada-olive.webp";
import profile from "@auray/brand/images/placeholders/editorial-profile-monochrome.webp";
import silk from "@auray/brand/images/placeholders/street-silk-blue.webp";
import {
  Alert,
  Badge,
  Button,
  ButtonLink,
  Checkbox,
  EmptyState,
  Logo,
  OptionGroup,
  Price,
  ProductCard,
  SelectField,
  Skeleton,
  Spinner,
  StatusBadge,
  TextareaField,
  TextField,
  statusMaps,
  type StatusKind,
} from "../../components/ui";
import { DialogDemo, StepperDemo } from "./demos";

export const metadata: Metadata = {
  title: "Design system — Auray",
  robots: { index: false, follow: false },
};

/** Living reference for DESIGN.md. Hidden in production unless DESIGN_SYSTEM_PREVIEW=true. */
function previewEnabled(): boolean {
  return process.env.NODE_ENV !== "production" || process.env.DESIGN_SYSTEM_PREVIEW === "true";
}

function Section({ id, title, intro, children }: { id: string; title: string; intro?: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="flex flex-col gap-8 border-t border-border py-16">
      <div className="flex max-w-prose flex-col gap-2">
        <h2 id={`${id}-title`} className="font-display text-display-sm text-text">
          {title}
        </h2>
        {intro ? <p className="text-body text-text-muted">{intro}</p> : null}
      </div>
      {children}
    </section>
  );
}

function Swatch({ name, token, className, dark }: { name: string; token: string; className: string; dark?: boolean }) {
  return (
    <div className="flex flex-col gap-2">
      <div className={`flex h-24 items-end rounded-card border border-border p-3 ${className}`}>
        <span className={`text-label font-semibold uppercase ${dark ? "text-ivory" : "text-wine"}`}>Aa</span>
      </div>
      <p className="text-small font-semibold text-text">{name}</p>
      <code className="text-caption text-text-muted">{token}</code>
    </div>
  );
}

const surfaces = [
  ["Surface", "--color-surface", "bg-surface"],
  ["Surface raised", "--color-surface-raised", "bg-surface-raised"],
  ["Surface sunken", "--color-surface-sunken", "bg-surface-sunken"],
  ["Brand (olive)", "--color-surface-brand", "bg-surface-brand", true],
  ["Support (wine)", "--color-surface-support", "bg-surface-support", true],
  ["Text muted", "--color-text-muted", "bg-text-muted", true],
  ["Border strong", "--color-border-strong", "bg-border-strong", true],
  ["Border", "--color-border", "bg-border"],
] as const;

const feedbackTones = [
  ["success", "border-success-border bg-success-bg text-success"],
  ["warning", "border-warning-border bg-warning-bg text-warning"],
  ["danger", "border-danger-border bg-danger-bg text-danger"],
  ["info", "border-info-border bg-info-bg text-info"],
] as const;

const typeScale = [
  ["display-xl", "font-display text-display-xl", "Timeless. Versatile. You"],
  ["display-lg", "font-display text-display-lg", "Quiet confidence"],
  ["display-md", "font-display text-display-md", "New arrivals"],
  ["display-sm", "font-display text-display-sm", "Your bag"],
  ["title", "font-display text-title", "Order AUR-SAMPLE-0001"],
  ["body-lg", "text-body-lg font-light", "Clean lines, considered fabrics and an understated sense of luxury."],
  ["body", "text-body", "Delivery is arranged and paid separately — we'll contact you with a quote."],
  ["small", "text-small", "Prices include VAT where applicable."],
  ["caption", "text-caption text-text-muted", "Photo: placeholder imagery"],
  ["label", "text-label font-semibold uppercase", "Size guide"],
] as const;

export default function DesignSystemPage() {
  if (!previewEnabled()) notFound();

  return (
    <main className="mx-auto w-full max-w-page px-4 pb-24 sm:px-6 lg:px-10">
      <header className="flex flex-col gap-6 py-16 sm:py-24">
        <Logo variant="horizontal" width={220} className="text-olive" />
        <h1 className="font-display text-display-md text-text sm:text-display-lg">Design system</h1>
        <p className="max-w-prose text-body-lg font-light text-text-muted">
          The living reference for <code>DESIGN.md</code>. Every component and state shared by the storefront and the owner admin, built on
          the brand tokens in <code>BRAND.md</code>.
        </p>
        <nav aria-label="Sections" className="flex flex-wrap gap-x-6 gap-y-2">
          {["colour", "type", "buttons", "forms", "selection", "feedback", "status", "loading", "patterns"].map((id) => (
            <a key={id} href={`#${id}`} className="text-label font-semibold uppercase text-text underline-offset-4 hover:underline">
              {id}
            </a>
          ))}
        </nav>
      </header>

      <Section id="colour" title="Colour roles" intro="Olive leads, ivory is the base, wine carries text and detail. Never place wine on olive.">
        <div className="grid grid-cols-2 gap-6 sm:grid-cols-4">
          {surfaces.map(([name, token, cls, dark]) => (
            <Swatch key={token} name={name} token={token} className={cls} dark={Boolean(dark)} />
          ))}
        </div>
        <div className="grid gap-4 sm:grid-cols-4">
          {feedbackTones.map(([tone, cls]) => (
            <div key={tone} className={`rounded-card border px-4 py-3 ${cls}`}>
              <p className="text-label font-semibold uppercase">{tone}</p>
              <code className="text-caption">--color-{tone}</code>
            </div>
          ))}
        </div>
      </Section>

      <Section id="type" title="Typography" intro="Poiret One for display at 24px and up; Aileron for everything else.">
        <div className="flex flex-col divide-y divide-border">
          {typeScale.map(([token, cls, sample]) => (
            <div key={token} className="grid gap-2 py-5 sm:grid-cols-[10rem_1fr] sm:items-baseline">
              <code className="text-caption text-text-muted">text-{token}</code>
              <p className={`${cls} text-text`}>{sample}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section id="buttons" title="Buttons" intro="One primary action per view. Buttons are 44px tall by default; small (36px) is for dense admin tables only.">
        <div className="flex flex-wrap items-center gap-4">
          <Button>Add to bag</Button>
          <Button variant="secondary">Save for later</Button>
          <Button variant="ghost">View size guide</Button>
          <Button variant="danger">Cancel order</Button>
          <ButtonLink href="#buttons" variant="secondary">
            Link as button
          </ButtonLink>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <Button size="sm">Small</Button>
          <Button size="md">Medium</Button>
          <Button size="lg">Large</Button>
          <Button loading>Placing order</Button>
          <Button disabled>Disabled</Button>
          <Button variant="secondary" disabled>
            Disabled
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-4 rounded-card bg-surface-brand p-6">
          <Button variant="inverse">Shop the collection</Button>
          <span className="text-small text-text-inverse">Inverse button on olive</span>
        </div>
      </Section>

      <Section id="forms" title="Form fields" intro="Labels are always visible. Hints and errors are linked to the control and read out by screen readers.">
        <div className="grid gap-8 md:grid-cols-2">
          <TextField id="ds-name" label="Full name" autoComplete="name" required placeholder="As it should appear on the parcel" />
          <TextField id="ds-email" label="Email" type="email" required hint="We send your receipt and order updates here." />
          <TextField id="ds-phone" label="Phone" type="tel" required defaultValue="0800" error="Enter a valid Nigerian phone number." />
          <TextField id="ds-company" label="Company" optional disabled placeholder="Disabled field" />
          <SelectField id="ds-state" label="State" required defaultValue="">
            <option value="" disabled>
              Choose a state
            </option>
            <option>Lagos</option>
            <option>Abuja (FCT)</option>
            <option>Oyo</option>
          </SelectField>
          <TextareaField id="ds-address" label="Delivery address" required hint="House number, street and nearest landmark." />
        </div>
        <div className="flex max-w-prose flex-col gap-6">
          <Checkbox
            id="ds-policy"
            name="policyAccepted"
            label={
              <>
                I have read and accept the{" "}
                <a href="#forms" className="underline underline-offset-4">
                  Business Policies
                </a>{" "}
                (version 3).
              </>
            }
            description="Required to place your order. This box is never pre-ticked."
          />
          <Checkbox id="ds-policy-error" label="I accept the Business Policies." error="Please accept the Business Policies to continue." />
        </div>
      </Section>

      <Section id="selection" title="Selection" intro="Variant choices use native radios. Sold-out options stay visible but cannot be selected.">
        <div className="flex flex-col gap-8">
          <OptionGroup
            name="ds-size"
            legend="Size"
            defaultValue="M"
            options={[
              { value: "XS", label: "XS", disabled: true },
              { value: "S", label: "S" },
              { value: "M", label: "M" },
              { value: "L", label: "L" },
              { value: "XL", label: "XL", disabled: true },
            ]}
          />
          <OptionGroup
            name="ds-colour"
            legend="Colour"
            defaultValue="olive"
            options={[
              { value: "olive", label: "Olive", swatch: "#636B2F" },
              { value: "wine", label: "Wine", swatch: "#660033" },
              { value: "ivory", label: "Ivory", swatch: "#FFFFE3", disabled: true },
            ]}
          />
          <StepperDemo />
        </div>
      </Section>

      <Section id="feedback" title="Feedback" intro="Alerts explain what happened and what to do next. Danger alerts interrupt; others are announced politely.">
        <div className="flex max-w-3xl flex-col gap-4">
          <Alert tone="info" title="Delivery is not included">
            Your total covers the products only. We&apos;ll contact you with a delivery quote, paid separately outside this website.
          </Alert>
          <Alert tone="success" title="Payment confirmed">
            Thank you. Your receipt has been emailed to you.
          </Alert>
          <Alert tone="warning" title="Payment still processing" action={<Button size="sm" variant="secondary">Refresh status</Button>}>
            Leaving the payment page does not confirm payment. We&apos;ll update this page once Bachs confirms it.
          </Alert>
          <Alert tone="danger" title="Some items changed" action={<Button size="sm" variant="secondary">Review bag</Button>}>
            The Cotton Shirt in size M sold out while you were checking out.
          </Alert>
          <div>
            <DialogDemo />
          </div>
        </div>
      </Section>

      <Section id="status" title="Status badges" intro="Order, product payment, fulfilment and delivery payment are independent. Show each one separately.">
        <div className="flex flex-col gap-6">
          {(Object.keys(statusMaps) as StatusKind[]).map((kind) => (
            <div key={kind} className="grid gap-3 sm:grid-cols-[10rem_1fr] sm:items-center">
              <code className="text-caption text-text-muted">{kind}</code>
              <div className="flex flex-wrap gap-2">
                {Object.keys(statusMaps[kind]).map((value) => (
                  <StatusBadge key={value} kind={kind} value={value as never} />
                ))}
              </div>
            </div>
          ))}
          <div className="grid gap-3 sm:grid-cols-[10rem_1fr] sm:items-center">
            <code className="text-caption text-text-muted">brand</code>
            <div>
              <Badge tone="brand">New in</Badge>
            </div>
          </div>
        </div>
      </Section>

      <Section id="loading" title="Loading and empty states" intro="Skeletons mirror the final layout. Empty states always offer a way forward.">
        <div aria-busy="true" className="grid grid-cols-2 gap-6 md:grid-cols-4">
          <span className="sr-only">Loading products</span>
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex flex-col gap-3">
              <Skeleton className="aspect-[4/5]" />
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-4 w-1/3" />
            </div>
          ))}
        </div>
        <div className="flex items-center gap-3 text-text">
          <Spinner label="Checking payment status" />
          <span className="text-small">Checking payment status…</span>
        </div>
        <div className="rounded-card border border-border bg-surface-raised">
          <EmptyState
            title="Your bag is empty"
            description="Pieces you add will wait here while you browse."
            action={<ButtonLink href="#patterns">Continue shopping</ButtonLink>}
          />
        </div>
      </Section>

      <Section id="patterns" title="Patterns" intro="Product tiles use a 4:5 image, the name and the lowest current price. Prices are always formatted from integer kobo.">
        <div className="grid grid-cols-2 gap-x-4 gap-y-10 md:grid-cols-4 md:gap-x-6">
          <ProductCard href="#patterns" name="Draped Headwrap Set" fromPriceKobo={4500000} image={{ src: headwrap, alt: "Model in a draped pink headwrap and gold structured top" }} />
          <ProductCard href="#patterns" name="Olive Agbada" fromPriceKobo={12000000} image={{ src: agbada, alt: "Man in an olive patterned agbada holding a cane" }} />
          <ProductCard href="#patterns" name="Tailored Black Blazer" fromPriceKobo={6850050} image={{ src: profile, alt: "Black and white profile of a woman in a black blazer" }} soldOut />
          <ProductCard href="#patterns" name="Silk Statement Coat" fromPriceKobo={9800000} image={{ src: silk, alt: "Woman in a flowing blue silk coat on a city street" }} />
        </div>
        <p className="text-small text-text-muted">
          Price examples: <Price amountKobo={2500000} /> · <Price amountKobo={2500050} /> · <Price amountKobo={99} />
        </p>
      </Section>
    </main>
  );
}
