import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import headwrap from "@auray/brand/images/placeholders/editorial-headwrap-warm.webp";
import agbada from "@auray/brand/images/placeholders/menswear-agbada-olive.webp";
import profile from "@auray/brand/images/placeholders/editorial-profile-monochrome.webp";
import silk from "@auray/brand/images/placeholders/street-silk-blue.webp";
import Image from "next/image";
import {
  Accordion,
  Alert,
  ArrowDisc,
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
  title: "Design system",
  robots: { index: false, follow: false },
};

/** Living reference for DESIGN.md. Hidden in production unless DESIGN_SYSTEM_PREVIEW=true. */
function previewEnabled(): boolean {
  return process.env.NODE_ENV !== "production" || process.env.DESIGN_SYSTEM_PREVIEW === "true";
}

const sections = [
  ["identity", "Identity"],
  ["colour", "Colour"],
  ["type", "Typography"],
  ["actions", "Actions"],
  ["finish", "Finish"],
  ["forms", "Forms"],
  ["selection", "Selection"],
  ["feedback", "Feedback"],
  ["status", "Status"],
  ["loading", "Loading and empty"],
  ["product", "Product"],
] as const;

function Section({ id, index, title, intro, children }: { id: string; index: number; title: string; intro?: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-12 border-t border-border py-20 first:border-t-0 first:pt-0">
      <div className="mb-12 flex max-w-prose flex-col gap-3">
        <p className="eyebrow text-text-muted">{String(index).padStart(2, "0")}</p>
        <h2 id={`${id}-title`} className="font-display text-display-sm text-text">
          {title}
        </h2>
        {intro ? <p className="text-body text-text-muted">{intro}</p> : null}
      </div>
      {children}
    </section>
  );
}

function Swatch({ name, token, hex, className, dark }: { name: string; token: string; hex?: string; className: string; dark?: boolean }) {
  return (
    <div className="flex flex-col gap-3">
      <div className={`flex aspect-[4/5] items-end p-4 ${className}`}>
        <span className={`font-display text-title ${dark ? "text-ivory" : "text-wine"}`}>Aa</span>
      </div>
      <div className="flex flex-col">
        <p className="text-small text-text">{name}</p>
        <code className="text-caption text-text-muted">{hex ?? token}</code>
      </div>
    </div>
  );
}

const palette = [
  ["Olive Grove", "--color-olive", "#636B2F", "bg-olive", true],
  ["Ivory Silk", "--color-ivory", "#FFFFE3", "bg-ivory ring-1 ring-inset ring-border", false],
  ["Royal Wine", "--color-wine", "#660033", "bg-wine", true],
] as const;

const roles = [
  ["Surface raised", "--color-surface-raised", "bg-surface-raised ring-1 ring-inset ring-border"],
  ["Surface sunken", "--color-surface-sunken", "bg-surface-sunken"],
  ["Text muted", "--color-text-muted", "bg-text-muted"],
  ["Border strong", "--color-border-strong", "bg-border-strong"],
] as const;

const feedbackTones = [
  ["Success", "bg-success-bg text-success"],
  ["Warning", "bg-warning-bg text-warning"],
  ["Danger", "bg-danger-bg text-danger"],
  ["Info", "bg-info-bg text-info"],
] as const;

const typeScale = [
  ["display-2xl · 56–136", "font-display text-display-2xl", "Timeless. Versatile. You"],
  ["display-xl · 48–88", "font-display text-display-xl", "Fewer, better pieces."],
  ["display-lg · 48", "font-display text-display-lg", "Quiet confidence"],
  ["display-md · 36", "font-display text-display-md", "New arrivals"],
  ["display-sm · 28", "font-display text-display-sm", "Your bag"],
  ["title · 24", "font-display text-title", "Order AUR-1042"],
  ["body-lg · 16", "text-body-lg font-light", "Clean lines, considered fabrics and an understated sense of luxury."],
  ["body · 14", "text-body", "Delivery is arranged and paid separately. We'll contact you with a quote."],
  ["small · 13", "text-small", "Olive Agbada, ₦120,000"],
  ["caption · 12", "text-caption text-text-muted", "Email address"],
  ["label · 12", "eyebrow", "New season"],
] as const;

export default function DesignSystemPage() {
  if (!previewEnabled()) notFound();

  return (
    <main className="mx-auto w-full max-w-page px-5 pb-32 sm:px-8 lg:px-12">
      <header className="flex flex-col gap-8 border-b border-border py-16 sm:py-24">
        <Logo variant="wordmark" width={132} className="text-olive" />
        <h1 className="font-display text-display-md text-text sm:text-display-lg">Design system</h1>
        <p className="max-w-prose text-body-lg font-light text-text-muted">
          The living reference for <code className="text-small">DESIGN.md</code>: every token, component and state shared by the storefront and
          the owner admin. Editorial gloss: photography first, campaign-scale Poiret One, small and light Aileron, square images and
          lacquered pill controls.
        </p>
      </header>

      <div className="grid gap-12 pt-16 lg:grid-cols-[13rem_1fr] lg:gap-20">
        <nav aria-label="Sections" className="lg:sticky lg:top-10 lg:self-start">
          <ol className="flex flex-wrap gap-x-6 gap-y-3 lg:flex-col">
            {sections.map(([id, label], i) => (
              <li key={id}>
                <a href={`#${id}`} className="link-draw text-small text-text">
                  <span className="mr-3 text-text-subtle tabular-nums">{String(i + 1).padStart(2, "0")}</span>
                  {label}
                </a>
              </li>
            ))}
          </ol>
        </nav>

        <div className="min-w-0">
          <Section id="identity" index={1} title="Identity" intro="Three logo versions. There is no horizontal lockup: horizontal placements use the wordmark alone.">
            <div className="grid gap-px bg-border sm:grid-cols-3">
              <div className="flex aspect-square items-center justify-center bg-surface">
                <Logo variant="primary" width={160} className="text-olive" />
              </div>
              <div className="flex aspect-square items-center justify-center bg-olive">
                <Logo variant="wordmark" width={150} className="text-ivory" />
              </div>
              <div className="flex aspect-square items-center justify-center bg-surface">
                <Logo variant="mark" width={56} className="text-wine" />
              </div>
            </div>
            <div className="mt-4 grid gap-4 text-caption text-text-muted sm:grid-cols-3">
              <p>Primary · brand moments</p>
              <p>Wordmark · headers, footers, receipts</p>
              <p>Logomark · icons and small spaces</p>
            </div>
          </Section>

          <Section id="colour" index={2} title="Colour" intro="Olive leads, ivory is the canvas, wine carries text and detail. Imagery brings the rest. Never place wine on olive.">
            <div className="grid grid-cols-3 gap-4 sm:gap-6">
              {palette.map(([name, token, hex, cls, dark]) => (
                <Swatch key={token} name={name} token={token} hex={hex} className={cls} dark={dark} />
              ))}
            </div>
            <div className="mt-12 grid grid-cols-2 gap-4 sm:grid-cols-4 sm:gap-6">
              {roles.map(([name, token, cls]) => (
                <div key={token} className="flex flex-col gap-3">
                  <div className={`h-20 ${cls}`} />
                  <p className="text-small text-text">{name}</p>
                  <code className="-mt-2 text-caption text-text-muted">{token}</code>
                </div>
              ))}
            </div>
            <div className="mt-12 grid grid-cols-2 gap-4 sm:grid-cols-4 sm:gap-6">
              {feedbackTones.map(([tone, cls]) => (
                <div key={tone} className={`px-4 py-5 ${cls}`}>
                  <p className="eyebrow">{tone}</p>
                </div>
              ))}
            </div>
          </Section>

          <Section id="type" index={3} title="Typography" intro="Poiret One appears rarely and large. Aileron does the work, small and light, the way the best houses set type.">
            <div className="flex flex-col divide-y divide-border border-y border-border">
              {typeScale.map(([token, cls, sample]) => (
                <div key={token} className="grid gap-2 py-6 sm:grid-cols-[9rem_1fr] sm:items-baseline">
                  <code className="text-caption text-text-subtle">{token}</code>
                  <p className={`${cls} text-text`}>{sample}</p>
                </div>
              ))}
            </div>
          </Section>

          <Section
            id="actions"
            index={4}
            title="Actions"
            intro="Lacquered pills that press slightly. One filled action per view; everything else is an outline or a text link. An arrow sits in its own small disc."
          >
            <div className="flex flex-wrap items-center gap-4">
              <Button>Add to bag</Button>
              <ButtonLink href="#actions">
                Continue to checkout
                <ArrowDisc />
              </ButtonLink>
              <Button variant="secondary">Save for later</Button>
              <Button variant="link">Size guide</Button>
              <ButtonLink href="#actions" variant="secondary">
                Link as button
              </ButtonLink>
            </div>
            <div className="mt-8 flex flex-wrap items-center gap-4">
              <Button size="sm">Small</Button>
              <Button size="lg">Large</Button>
              <Button loading>Placing order</Button>
              <Button disabled>Unavailable</Button>
              <Button variant="danger">Cancel order</Button>
            </div>
            <div className="mt-8 flex flex-wrap items-center gap-4 bg-olive p-8">
              <Button variant="inverse">Shop the collection</Button>
              <Button variant="inverse-outline">Shop women</Button>
            </div>
            <div className="relative mt-8 flex min-h-56 items-end overflow-hidden p-8">
              <Image src={headwrap} alt="" fill sizes="(min-width: 1024px) 60vw, 100vw" className="object-cover" />
              <div aria-hidden="true" className="absolute inset-0 bg-linear-to-t from-black/60 to-transparent" />
              <ButtonLink href="#actions" variant="glass" className="relative">
                Shop now
                <ArrowDisc />
              </ButtonLink>
            </div>
            <p className="mt-3 text-caption text-text-muted">Glass buttons are only for controls laid over photography.</p>
            <p className="mt-8 text-body text-text">
              Inline links{" "}
              <a href="#actions" className="link-static">
                stay underlined
              </a>{" "}
              or{" "}
              <a href="#actions" className="link-draw">
                draw their line on hover
              </a>
              .
            </p>
          </Section>

          <Section id="finish" index={5} title="Finish" intro="Gloss where things float, square images, pill controls, a faint paper grain over the storefront.">

            <div className="grid gap-6 sm:grid-cols-2">

              <div className="relative flex aspect-[4/3] items-end overflow-hidden p-5">

                <Image src={agbada} alt="" fill sizes="(min-width: 640px) 30vw, 100vw" className="object-cover" />

                <span className="glass-dark relative rounded-pill px-4 py-2 text-small">glass-dark · controls over photos</span>

              </div>

              <div className="flex aspect-[4/3] flex-col justify-between bg-surface-sunken p-5">

                <span className="glass rounded-pill px-4 py-2 text-small text-text">glass · small floating panels</span>

                <p className="text-caption text-text-muted">Never on bars that content scrolls under: the header and filter bar stay opaque.</p>

              </div>

              <div className="group sheen relative aspect-[4/3] overflow-hidden">

                <Image src={silk} alt="" fill sizes="(min-width: 640px) 30vw, 100vw" className="object-cover" />

              </div>

              <div className="flex flex-col justify-center gap-4">

                <p className="text-small text-text">Hover the image: a slow band of light (sheen).</p>

                <div className="flex flex-wrap gap-2">

                  <span className="inline-flex h-10 items-center rounded-pill bg-text px-5 text-small text-text-inverse">Women</span>

                  <span className="inline-flex h-10 items-center rounded-pill border border-border px-5 text-small text-text-muted">Men</span>

                  <span className="inline-flex min-h-9 items-center rounded-pill border border-border bg-surface-raised px-4 text-caption text-text">Size M ×</span>

                </div>

                <p className="index flex gap-4 text-text-muted"><span>01</span><span>Our view</span></p>

              </div>

            </div>

          </Section>


          <Section id="forms" index={6} title="Forms" intro="Labels sit above in small type. Inputs are 16px so phones never zoom, with a square hairline border that firms up on focus.">
            <div className="grid max-w-3xl gap-8 md:grid-cols-2">
              <TextField id="ds-name" label="Full name" autoComplete="name" required placeholder="As it should appear on the parcel" />
              <TextField id="ds-email" label="Email" type="email" required hint="For your receipt and order updates." />
              <TextField id="ds-phone" label="Phone" type="tel" required defaultValue="0800" error="Enter a valid Nigerian phone number." />
              <TextField id="ds-company" label="Company" optional disabled placeholder="Disabled" />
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
            <div className="mt-12 flex max-w-prose flex-col gap-6">
              <Checkbox
                id="ds-policy"
                name="policyAccepted"
                label={
                  <>
                    I have read and accept the{" "}
                    <a href="#forms" className="link-static">
                      Legal and Policies
                    </a>{" "}
                    (version 3).
                  </>
                }
                description="Required to place your order. This box is never pre-ticked."
              />
              <Checkbox id="ds-policy-error" label="I accept the Legal and Policies collection." error="Please accept the Legal and Policies collection to continue." />
            </div>
          </Section>

          <Section id="selection" index={7} title="Selection" intro="Sizes are outline pills that fill when chosen. Colours are swatches with a name. Sold-out options stay visible, dashed and struck through.">
            <div className="flex max-w-md flex-col gap-10">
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

          <Section id="feedback" index={8} title="Feedback" intro="Say what happened and what to do next. Standing notices use the quiet style: hairlines, no fill.">
            <div className="flex max-w-3xl flex-col gap-4">
              <Alert tone="quiet" title="Delivery is not included">
                Your total covers the products only. We&apos;ll contact you with a delivery quote, paid separately outside this website.
              </Alert>
              <Alert tone="success" title="Payment confirmed">
                Thank you. Your receipt has been emailed to you.
              </Alert>
              <Alert tone="warning" title="Payment still processing" action={<Button size="sm" variant="secondary">Refresh</Button>}>
                Leaving the payment page does not confirm payment. We&apos;ll update this page once payment is confirmed.
              </Alert>
              <Alert tone="danger" title="Some items changed" action={<Button size="sm" variant="secondary">Review bag</Button>}>
                The Cotton Shirt in size M sold out while you were checking out.
              </Alert>
              <div className="pt-4">
                <DialogDemo />
              </div>
            </div>
          </Section>

          <Section id="status" index={9} title="Status" intro="Order, product payment, fulfilment and delivery payment are independent. Show each one separately.">
            <div className="flex flex-col gap-6">
              {(Object.keys(statusMaps) as StatusKind[]).map((kind) => (
                <div key={kind} className="grid gap-3 sm:grid-cols-[9rem_1fr] sm:items-center">
                  <code className="text-caption text-text-subtle">{kind}</code>
                  <div className="flex flex-wrap gap-2">
                    {Object.keys(statusMaps[kind]).map((value) => (
                      <StatusBadge key={value} kind={kind} value={value as never} />
                    ))}
                  </div>
                </div>
              ))}
              <div className="grid gap-3 sm:grid-cols-[9rem_1fr] sm:items-center">
                <code className="text-caption text-text-subtle">brand</code>
                <div>
                  <Badge tone="brand">New in</Badge>
                </div>
              </div>
            </div>
          </Section>

          <Section id="loading" index={10} title="Loading and empty" intro="Skeletons mirror the final layout. Empty states always offer a way forward.">
            <div aria-busy="true" className="grid grid-cols-2 gap-x-3 gap-y-10 md:grid-cols-4">
              <span className="sr-only">Loading products</span>
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="flex flex-col gap-4">
                  <Skeleton className="aspect-[3/4]" />
                  <Skeleton className="h-3 w-3/4" />
                  <Skeleton className="h-3 w-1/3" />
                </div>
              ))}
            </div>
            <div className="mt-10 flex items-center gap-3 text-text">
              <Spinner label="Checking payment status" />
              <span className="text-small">Checking payment status…</span>
            </div>
            <div className="mt-10 border-y border-border">
              <EmptyState
                title="Your bag is empty"
                description="Pieces you add will wait here while you browse."
                action={<ButtonLink href="#product">Continue shopping</ButtonLink>}
              />
            </div>
          </Section>

          <Section id="product" index={11} title="Product" intro="Tall 3:4 images, then the name and price in small type. Prices are always formatted from integer kobo.">
            <div className="grid grid-cols-2 gap-x-3 gap-y-12 md:grid-cols-4">
              <ProductCard href="#product" name="Draped Headwrap Set" fromPriceKobo={4500000} image={{ src: headwrap, alt: "Model in a sculpted fuchsia headwrap and gold top" }} />
              <ProductCard href="#product" name="Olive Agbada" fromPriceKobo={12000000} image={{ src: agbada, alt: "Man in an olive check agbada holding a cane" }} />
              <ProductCard href="#product" name="Tailored Black Blazer" fromPriceKobo={6850050} image={{ src: profile, alt: "Black and white profile of a woman in a black blazer" }} soldOut />
              <ProductCard href="#product" name="Silk Statement Coat" fromPriceKobo={9800000} image={{ src: silk, alt: "Woman in a flowing blue silk coat on a city street" }} />
            </div>
            <div className="mt-16 max-w-md">
              <Accordion
                items={[
                  { title: "Details", content: "Hand-finished three-piece agbada in olive check, with an embroidered neckline.", defaultOpen: true },
                  { title: "Size and fit", content: "Relaxed fit. Model is 188cm and wears size L." },
                  { title: "Delivery", content: "Delivery is quoted and paid separately outside this website. We'll contact you after you order." },
                ]}
              />
            </div>
            <p className="mt-10 text-small text-text-muted">
              Prices: <Price amountKobo={2500000} /> · <Price amountKobo={2500050} /> · <Price amountKobo={99} />
            </p>
          </Section>
        </div>
      </div>
    </main>
  );
}
