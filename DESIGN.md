# Auray design system

How Auray's storefront and owner admin look and behave. Brand identity (logo, palette, fonts, voice) is defined in `BRAND.md`; this file builds on it and never redefines brand values.

**Owner:** Abdul Rasheed Brimah owns UI/UX for both apps and implements the storefront. Aliyu Mohammed implements the admin from the specs below.
**Design source:** the UI is designed in code. The living reference is the storefront route `/design-system`, which shows every token, component and state. It runs in development; to show it in a deployed build, set `DESIGN_SYSTEM_PREVIEW=true`. It is always `noindex`.

## Where things live

| What | Path |
| --- | --- |
| Brand tokens (palette, fonts) | `packages/brand/tokens.css` |
| UI tokens (roles, type scale, shape, motion) and base styles | `packages/brand/ui.css` |
| Storefront components | `apps/web/storefront/src/components/ui/` |
| Status labels and tones (order, payment, fulfilment, delivery) | `apps/web/storefront/src/components/ui/status.ts` |
| Living reference | `apps/web/storefront/src/app/design-system/page.tsx` |
| Admin global styles (tokens already imported) | `apps/web/admin/src/app/globals.css` |

Both apps import the tokens the same way:

```css
@import "tailwindcss";
@import "@auray/brand/tokens.css";
@import "@auray/brand/ui.css";
```

## Principles

1. **Quiet luxury.** Generous space, few elements and one clear action per view. The product photography carries the colour.
2. **Olive leads, wine speaks.** Olive is for large surfaces, logos and primary actions. All text, lines and fine detail use wine on light surfaces, and ivory on olive or wine. Never put wine on olive.
3. **Honest commerce.** Show only server-provided prices and statuses. Never imply payment from a redirect, and always say that delivery is quoted and paid separately.
4. **Accessible by default.** Meet WCAG 2.2 AA: visible labels, keyboard support, 44px touch targets, and no meaning carried by colour alone.
5. **One language, two densities.** The storefront is spacious and editorial; the admin uses the same tokens at a denser rhythm.

## Tokens

Use Tailwind utilities generated from tokens (`bg-surface`, `text-text-muted`, `border-border-strong`, `text-display-md`, `rounded-control`). Never hard-code hex values or arbitrary font sizes in app code.

### Colour roles

| Token | Utility | Use |
| --- | --- | --- |
| `--color-surface` | `bg-surface` | Page background (ivory) |
| `--color-surface-raised` | `bg-surface-raised` | Cards, inputs, dialogs, popovers |
| `--color-surface-sunken` | `bg-surface-sunken` | Bands, table headers, image placeholders, skeletons |
| `--color-surface-brand` | `bg-surface-brand` | Hero blocks, primary buttons, brand panels (olive) |
| `--color-surface-support` | `bg-surface-support` | Footer, secondary feature blocks (wine) |
| `--color-text` | `text-text` | Body copy and headings on light surfaces (wine) |
| `--color-text-muted` | `text-text-muted` | Secondary copy, hints, metadata (7.4:1) |
| `--color-text-subtle` | `text-text-subtle` | Placeholders and disabled text only (3.75:1) |
| `--color-text-inverse` | `text-text-inverse` | Text on olive, wine and danger surfaces |
| `--color-border` | `border-border` | Decorative dividers |
| `--color-border-strong` | `border-border-strong` | Input and control outlines (4.3:1) |
| `--color-action` / `-hover` / `-active` | `bg-action` … | Primary actions and selected options (olive) |
| `--color-focus` | outline | Focus ring on light surfaces (wine). Use ivory on dark surfaces. |

**Feedback** colours each come as a set: `--color-{success|warning|danger|info}` for the foreground, plus `-bg` and `-border`. Every foreground passes 4.5:1 on its own background. Info uses wine. Danger is a true red (`#9A1B1F`), kept distinct from brand wine.

### Typography

| Token | Size / line height | Font | Use |
| --- | --- | --- | --- |
| `text-display-xl` | 72 / 1.05 | Poiret One | Home hero (desktop only) |
| `text-display-lg` | 56 / 1.08 | Poiret One | Campaign and page heroes |
| `text-display-md` | 40 / 1.12 | Poiret One | Page titles |
| `text-display-sm` | 32 / 1.15 | Poiret One | Section titles, empty states |
| `text-title` | 24 / 1.25 | Poiret One | Card, dialog and order titles |
| `text-body-lg` | 18 / 1.65 | Aileron Light | Intro paragraphs |
| `text-body` | 16 / 1.6 | Aileron | Default text and inputs |
| `text-small` | 14 / 1.5 | Aileron | Secondary info, hints, errors, table cells |
| `text-caption` | 12 / 1.45 | Aileron | Image credits, legal fine print |
| `text-label` | 12 / 1.2, tracking 0.2em | Aileron SemiBold, uppercase | Field labels, navigation, badges |

- Display sizes step down one level below `md` (768px). For example, a page title is `text-display-sm md:text-display-md`.
- Never set Poiret One below 24px, in bold or in all caps.
- Buttons use Aileron SemiBold uppercase with 0.16em tracking.

### Spacing and layout

- **Grid:** 4px base, using Tailwind's default spacing scale.
- **Page width:** content stops at `max-w-page` (1440px). Long text stops at `max-w-prose` (672px).
- **Gutters:** `px-4` on mobile, `sm:px-6`, `lg:px-10`.
- **Vertical rhythm:** section padding is `py-16` on mobile and `py-24` on desktop. Hero blocks use `py-24` to `py-32`.
- **Spacing in components:** use `gap-2` for a field's parts, `gap-6` between fields, and `gap-8` to `gap-10` between groups.
- **Product grid:** 2 columns on mobile, 3 from `md`, 4 from `xl`. Gaps are `gap-x-4 md:gap-x-6` and `gap-y-10`.

### Breakpoints

Use Tailwind's defaults, mobile-first: `sm` 640, `md` 768, `lg` 1024, `xl` 1280, `2xl` 1536. Design and test at 375, 768, 1024 and 1440.

### Shape, elevation and motion

- **Corners:** `rounded-control` (2px) for buttons, inputs, chips and badges. `rounded-card` (4px) for cards, alerts, dialogs and images. `rounded-full` only for colour swatches and avatars.
- **Elevation:** only overlays float. Dialogs and popovers use `shadow-overlay`, and product tiles may use `shadow-card-hover`. Everything else is flat, separated by space and 1px borders.
- **Motion:** 150ms for colour changes and 250–700ms for image and layout changes, both with `ease-soft`. Use the `animate-shimmer` animation for skeletons. `prefers-reduced-motion` turns animation off globally (in `ui.css`).

## Components

All storefront components live in `apps/web/storefront/src/components/ui/`. They are presentational, typed and server-component safe unless marked *client*.

| Component | File | Variants and states | Rules |
| --- | --- | --- | --- |
| Button / ButtonLink | `button.tsx` | `primary`, `secondary`, `ghost`, `danger`, `inverse`; sizes `sm` (36px, admin tables only), `md` (44px), `lg` (52px); `loading`, `disabled` | One primary per view. `loading` keeps the label, shows a spinner and sets `aria-busy`. Use ButtonLink for navigation only. |
| TextField, TextareaField, SelectField | `field.tsx` | default, hover, focus, `error`, `disabled`, `required`, `optional` | Always use a visible label. Hint and error text are linked through `aria-describedby`, and an error sets `aria-invalid`. Put errors below the field, written as a fix ("Enter a valid email address."). |
| Checkbox | `checkbox.tsx` | unchecked, checked, error, disabled | Policy and marketing consent are **never pre-checked**. The label may contain a link to the Business Policies. |
| OptionGroup | `option-group.tsx` | selected, unselected, sold out (struck through, disabled), focus | Native radios in a fieldset with a legend. Colour options show a swatch **and** a name. |
| QuantityStepper (*client*) | `quantity-stepper.tsx` | min, max, disabled ends | The value is announced politely. The server still validates quantity. |
| Alert | `alert.tsx` | `info`, `success`, `warning`, `danger`; optional title and action | `danger` uses `role="alert"`; the others use `role="status"`. Say what happened and what to do next. |
| Badge / StatusBadge | `badge.tsx`, `status.ts` | tones `neutral`, `success`, `warning`, `danger`, `info`, `brand` | Use StatusBadge for contract statuses so labels stay consistent. The text carries the meaning, not just the colour. |
| Price | `price.tsx` | — | Formats integer kobo (₦25,000 or ₦25,000.50). Display only; totals come from the API. |
| Dialog (*client*) | `dialog.tsx` | open, closed | Native `<dialog>`: Esc closes it, focus is trapped and then restored. Use it for confirmations and short tasks only. |
| Skeleton, Spinner | `skeleton.tsx`, `spinner.tsx` | — | Skeletons mirror the final layout. Wrap them in `aria-busy="true"` with a visually hidden label. |
| EmptyState | `empty-state.tsx` | optional action | A calm title in Poiret One, one sentence, one way forward. |
| ProductCard | `product-card.tsx` | default, hover, sold out | 4:5 image with `object-cover`. Sold-out products stay visible with a badge. Alt text describes the garment. |
| Logo / LogoMark | `logo.tsx`, `logo-mark.tsx` | primary, horizontal, wordmark, mark | Colour comes from `currentColor`. Respect the minimum sizes in BRAND.md. |

### Admin patterns (spec for implementation in `apps/web/admin`)

Build these with the same tokens and the component rules above. Copy storefront component code into the admin rather than importing across apps. Proposing a shared UI package needs engineering-lead approval (AGENTS.md: avoid unnecessary shared packages).

- **Shell:**
  - Left sidebar (240px) on `bg-surface-support` with ivory text: logo, then Dashboard, Products, Categories, Orders, Policies and Settings.
  - Below `lg` the sidebar collapses to a top bar with a menu button.
  - The content area is `bg-surface` with `px-6 py-8`.
- **Page header:** title in `text-display-sm`, short muted description, primary action on the right, wrapping below on mobile.
- **Data table:**
  - `text-small` rows, 52px tall. Header row is `bg-surface-sunken` with `text-label` uppercase, and rows are separated by `border-border`.
  - Sortable headers use `aria-sort`.
  - Row actions sit in the last column (ghost or `sm` buttons).
  - Below `md`, rows become stacked cards with label/value pairs.
  - Each table needs empty, loading (skeleton rows) and error (alert with retry) states.
- **Filters toolbar:** search field, status select and date range, with the active filters shown as removable chips.
- **Forms:**
  - Single column up to 720px, grouped into sections with `text-title` headings.
  - The sticky footer bar holds Save (primary) and Cancel (ghost).
  - Unsaved-change guard on leave.
- **Destructive and financial actions:**
  - Publishing a policy, refunding, cancelling an order or deleting a product always opens a Dialog that restates the effect and the amount.
  - Refunds also need the amount typed again.
  - The confirm button shows `loading` until the server confirms.
- **Status display:** order, product payment, fulfilment and delivery payment always appear as four separate StatusBadges, never merged.
- **Toast:** short confirmation after a save (`role="status"`), bottom-right, dismissed after 5 seconds. Errors use an inline Alert, not a toast.

## States every screen must handle

| State | Pattern |
| --- | --- |
| Loading | A skeleton matching the layout. For actions, a button `loading` state. Never a blank page. |
| Empty | EmptyState with one next step |
| Error (network/5xx) | `danger` Alert with a retry action and the support correlation ID in small text |
| Validation (422) | Map `fieldErrors` to fields, add a summary Alert at the top of the form, and focus the first invalid field |
| Conflict (409) | Explain what changed. For example, a stale policy reopens the policy with fresh acceptance, and changed stock returns to the cart with the affected lines marked. |
| Rate limited (429) | `warning` Alert that says when to try again, from `Retry-After` |
| Success | `success` Alert or a confirmation page with the order reference |
| Disabled | Disabled style plus a nearby reason (hint text) |

## Accessibility requirements

- **Contrast:** WCAG 2.2 AA throughout. Text pairings are listed in BRAND.md and the token tables above, and are checked by `packages/brand/test/brand.test.mjs`.
- **Focus:** a visible focus ring on every interactive element (`ui.css`).
- **Targets:** 44px minimum touch targets on the storefront.
- **Keyboard:** everything is reachable and operable in a logical order. The first element on every page is a skip link to `#main`.
- **Forms:** a programmatic label for every control, autocomplete attributes on checkout fields, and errors announced and linked to their field.
- **Structure:** landmarks (`header`, `nav`, `main`, `footer`), one `h1` per page and ordered headings.
- **Images:** meaningful alt text on product images, and empty alt on decorative ones.
- **Money and status:** never rely on colour alone. Prices are announced in full.
- **Motion:** respect `prefers-reduced-motion`.
- **Zoom:** test at 200% zoom and at 320px width with no horizontal scrolling.

## Key UI copy

Use these strings exactly so customers and the owner see consistent language:

- **Delivery disclosure** (cart, checkout review, receipt): "Your total covers the products only. Delivery is quoted and paid separately outside this website — we'll contact you with a quote."
- **Payment return:** "Leaving the payment page does not confirm payment. We'll update this page once payment is confirmed."
- **Policy changed (409):** "Our Business Policies were updated. Please read the latest version and accept it to place your order."
- **Availability changed (409):** "Some items in your bag changed while you were checking out. Please review your bag."

## Screen inventory

Status key:
- **Built:** implemented and in `/design-system`.
- **Specified:** layout defined here and implemented in the linked issue.

### Storefront (`apps/web/storefront`)

| Screen | Route | Layout (mobile → desktop) | Key components and states | Issue |
| --- | --- | --- | --- | --- |
| Header, footer, shell | all | Sticky ivory header: horizontal logo left, Shop and Policies in the centre, bag on the right. Mobile: logo plus menu and bag icons. Wine footer with ivory text, support contact and policy link. | Skip link, nav, bag count | COD-388 · Specified |
| Home | `/` | Full-bleed hero image with olive overlay panel and a Poiret headline, then a category row, a "New in" grid of 4 and a brand story band | ProductCard, ButtonLink inverse | COD-388 / COD-392 · Specified |
| Catalogue / category | `/shop`, `/shop/[category]` | Page title, category tabs (horizontal scroll on mobile), filters (size, colour, in stock) in a drawer on mobile and an inline bar on desktop, then a product grid with "Load more" (cursor) | ProductCard, OptionGroup, Skeleton grid, EmptyState (no results) | COD-392 · Specified |
| Search | `/shop?q=` | As catalogue, titled "Results for '…'" | EmptyState with a clear-search action | COD-392 · Specified |
| Product detail | `/products/[slug]` | Mobile: swipeable images, then details. Desktop: 7/5 split with a vertical image stack on the left and a sticky details panel on the right (name, price, colour and size OptionGroups, QuantityStepper, Add to bag, description, delivery note) | OptionGroup sold out, Button loading, Alert info (delivery) | COD-392 · Specified |
| Cart | `/cart` | Lines (image, name, variant, stepper, remove, line total), then a summary card with the product total and delivery disclosure. Desktop: 8/4 split with a sticky summary. | Price from preview API, Alert danger (availability changed), EmptyState | COD-398 · Specified |
| Checkout | `/checkout` | Single column on mobile. Desktop: 7/5 split with the form on the left and a sticky order summary on the right. Steps: 1 Contact and delivery, 2 Review (inline confirmation of entered details) with policy Checkbox, 3 Pay (redirects to Bachs) | TextField with autocomplete, Checkbox unchecked, Alert (validation summary, policy changed, rate limited), Button loading | COD-399 · Specified |
| Payment return | `/checkout/return` | Centred status panel that polls the private order and shows the server state only | Spinner, Alert warning (pending), danger (failed), success | COD-399 · Specified |
| Receipt / order status | `/receipt/[reference]#token` | Order reference title, four separate StatusBadges, item list, product total, delivery disclosure, Print/Download | StatusBadge ×4, Price, Button secondary (print) | COD-402 · Specified |
| Business Policies | `/policies` | Prose layout (`max-w-prose`), version and published date at the top, readable headings | Typography only | COD-431 · Specified |
| Support / contact | `/support` | Store contact channels from settings, with returns/exchanges guidance (no refund portal) | — | COD-387 / COD-432 · Specified |
| Not found / error | `not-found`, `error` | EmptyState with "Back to shop" | EmptyState | COD-388 · Specified |

### Admin (`apps/web/admin`, implemented by Aliyu Mohammed)

| Screen | Layout | Notes | Issue |
| --- | --- | --- | --- |
| Sign in | Centred card on ivory, primary logo above, email and password fields, primary button | Error copy never reveals which field was wrong. Rate-limit Alert. | COD-385 / COD-404 |
| Dashboard | Shell, then 4 summary tiles (orders awaiting fulfilment, paid today, low stock, on hold), then the recent orders table | Tiles link to filtered lists | COD-404 |
| Products list | Page header with "New product", filters toolbar, data table (image, name, category, price range, stock summary, status) | Low and zero stock use warning and neutral badges | COD-393 |
| Product editor | Form sections: Details, Media (upload grid with reorder and alt text), Variants (size × colour table with price and stock per row), Visibility | Stock edits per variant. Inline errors per row. | COD-393 / COD-394 |
| Categories | Table plus a slide-over or dialog form | Sort order control | COD-393 |
| Orders list | Filters by order and payment status, then a table (reference, date, customer, total, four status badges) | No raw provider data | COD-400 |
| Order detail | Header (reference, created date), status row (4 badges), items, customer and delivery address, a fulfilment panel (status select, delivery quote, manual delivery-payment status, notes), payment history, refund action | Delivery fields never affect product payment | COD-400 / COD-405 |
| Refund review | Dialog: original charge, refundable amount, retyped amount, reason, confirm | States: requested, pending, succeeded, failed | COD-410 |
| Policies | Version history table, draft editor (Markdown with preview in storefront styles), Publish dialog explaining that it affects future checkouts only | Published versions are read-only | COD-406 |
| Business settings | Form: store name, support email, phone and WhatsApp, address shown on storefront and receipts | — | COD-432 |

## Ownership of shared files

| Path | Owner | Notes |
| --- | --- | --- |
| `BRAND.md`, `DESIGN.md`, `packages/brand/**` | Abdul Rasheed (design) | Changes need a PR reviewed by the design owner |
| `apps/web/storefront/**` | Abdul Rasheed | — |
| `apps/web/admin/**` | Aliyu Mohammed | UI follows this document. Ask the design owner about deviations. |
