# Auray design system

How Auray's storefront and owner admin look and behave. Brand identity (logo, palette, fonts, voice) is defined in `BRAND.md`; this file builds on it and never redefines brand values.

**Owner:** Abdul Rasheed Brimah owns UI/UX for both apps and implements the storefront. Aliyu Mohammed implements the admin from the specs below.
**Design source:** the UI is designed in code. The living reference is the storefront route `/design-system`, which shows every token, component and state. It runs in development; to show it in a deployed build, set `DESIGN_SYSTEM_PREVIEW=true`. It is always `noindex`.

## Where things live

| What | Path |
| --- | --- |
| Brand tokens (palette, fonts) | `packages/brand/tokens.css` |
| UI tokens, utilities (`eyebrow`, `link-draw`, `link-static`) and base styles | `packages/brand/ui.css` |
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

## The standard we hold ourselves to

The language started from the quiet-luxury houses (Totême, The Row, Lemaire) and was pushed further after studying Khaite, Jacquemus and Bottega Veneta, which stay minimal without going flat. What works on those sites, and what we adopt:

- **Photography is the page.** Campaign images run full-bleed and edge to edge. Type and controls sit on top of the image in ivory, not in boxes beside it.
- **Big type, rarely.** Poiret One appears at campaign scale (up to 136px) so its hairline strokes read as couture, not as faint text. Everything else is small Aileron.
- **Gloss where things float.** Controls laid over photography are clear glass with a light top edge. Chrome that content scrolls under (the header and the filter bar) stays opaque, because see-through chrome is distracting while scrolling. Primary buttons are lacquered olive pills with a soft highlight and a tinted shadow. Images catch a slow band of light on hover.
- **Square images, round controls.** Photographs, cards and form fields stay square. Buttons, tabs, filter selects, size options and chips are pills.
- **One dark moment.** Each long page has at most one deep wine section. It gives the ivory pages a change of pace without breaking the palette.
- **Texture, not flatness.** A faint paper grain sits over the whole site.
- **Editorial rhythm.** Asymmetric splits, small numbered section labels (`01  Our view`) and generous space instead of evenly centred blocks.
- **Slow, weighted motion.** Hero words rise in, sections blur and fade up, images settle and zoom slowly. Nothing bounces.

## Principles

1. **Demure, not plain.** Choose the quieter option for interface (smaller, lighter, fewer elements), and let photography, scale and finish carry the drama.
2. **Olive leads, wine speaks.** Olive is for large surfaces, the logo and the primary action. Text, lines and fine detail use wine on light surfaces and ivory on olive or wine. Never put wine on olive.
3. **Honest commerce.** Show only server-provided prices and statuses. Never imply payment from a redirect, and always say that delivery is quoted and paid separately.
4. **Accessible by default.** Meet WCAG 2.2 AA: visible labels, keyboard support, 44px touch targets, and no meaning carried by colour alone.
5. **One language, two densities.** The storefront is spacious and editorial; the admin uses the same tokens at a denser rhythm.

## Tokens

Use Tailwind utilities generated from tokens (`bg-surface`, `text-text-muted`, `border-border-strong`, `text-display-md`). Never hard-code hex values or arbitrary font sizes in app code.

### Colour roles

| Token | Utility | Use |
| --- | --- | --- |
| `--color-surface` | `bg-surface` | Page background (ivory) |
| `--color-surface-raised` | `bg-surface-raised` | Inputs, dialogs, popovers |
| `--color-surface-sunken` | `bg-surface-sunken` | Image wells, bands, skeletons |
| `--color-surface-brand` | `bg-surface-brand` | Announcement bar, footer, primary buttons (olive) |
| `--color-surface-support` | `bg-surface-support` | Rare secondary feature blocks (wine) |
| `--color-surface-deep` | `bg-surface-deep` | The one dark moment per page, and image wells behind full-bleed photography (deep wine `#4A0025`; ivory on it is 13:1) |
| `--color-text` | `text-text` | Body copy and headings on light surfaces (wine) |
| `--color-text-muted` | `text-text-muted` | Prices, secondary copy, hints, metadata (7.4:1) |
| `--color-text-subtle` | `text-text-subtle` | Placeholders, disabled text and decorative numbering only (3.75:1) |
| `--color-text-inverse` | `text-text-inverse` | Text on olive, wine, danger surfaces and photography |
| `--color-border` | `border-border` | Hairline dividers |
| `--color-border-strong` | `border-border-strong` | Input and control outlines (4.3:1) |
| `--color-action` / `-hover` / `-active` | `bg-action` … | Primary actions and selected options (olive) |
| `--color-focus` | outline | Focus ring on light surfaces (wine). Use ivory on dark surfaces. |

**Feedback** colours each come as a set: `--color-{success|warning|danger|info}` for the foreground, plus `-bg` and `-border`. Every foreground passes 4.5:1 on its own background. Info uses wine. Danger is a true red (`#9A1B1F`), kept distinct from brand wine.

### Typography

| Token | Size / line height | Font | Use |
| --- | --- | --- | --- |
| `text-display-2xl` | 56 → 136 (fluid) / 0.96 | Poiret One | Home hero and campaign moments only |
| `text-display-xl` | 48 → 88 (fluid) / 1 | Poiret One | Section openers, category names over images, listing titles |
| `text-display-lg` | 48 / 1.08 | Poiret One | Campaign moments |
| `text-display-md` | 36 / 1.12 | Poiret One | Editorial statements, large page titles |
| `text-display-sm` | 28 / 1.2 | Poiret One | Page titles, empty states |
| `text-title` | 24 / 1.3 | Poiret One | Dialog, order and section titles (the smallest Poiret size) |
| `text-body-lg` | 16 / 1.7 | Aileron Light | Long-form copy and **all form inputs** (prevents iOS zoom) |
| `text-body` | 14 / 1.65 | Aileron | Default UI and body text |
| `text-small` | 13 / 1.55 | Aileron | Product names, prices, accordions, footer links |
| `text-caption` | 12 / 1.5 | Aileron | Field labels, hints, fine print |
| `eyebrow` (`text-label`) | 12 / 1.4, tracking 0.01em, sentence case | Aileron Regular | Navigation, labels, badges |
| `index` | 12, tabular figures, tracking 0.04em | Aileron | Numbered section labels (`01  Our view`) |

- **Phones first:** most visitors are on phones, so design at 375px first. Page titles use `text-display-md`, the product photo leaves the name and price on the first screen, primary actions stay within reach (sticky bag bar, folding checkout summary), and every target is 44px.
- Display sizes step down one level below `md` (768px). For example, a page title is `text-display-sm md:text-display-md`.
- Never set Poiret One below 24px, in bold or in all caps.
- **Sentence case everywhere.** No uppercase labels, buttons or navigation; Aileron reads as itself only in sentence case.
- **Never use semibold for decoration.** SemiBold is only for short alert titles. Hierarchy comes from size, case and colour, not weight.

### Spacing and layout

- **Grid:** 4px base, using Tailwind's default spacing scale.
- **Page width:** content stops at `max-w-page` (1440px). Long text stops at `max-w-prose` (640px). The product info column and forms use `max-w-narrow` (416px).
- **Gutters:** `px-5` on mobile, `sm:px-8`, `lg:px-12`.
- **Vertical rhythm:** sections use `py-24` to `py-28` on mobile and `py-36` to `py-44` on desktop. Space is the luxury: when in doubt, add more.
- **Editorial splits:** pair a large statement (7 of 12 columns) with one image (4 columns, offset). Avoid rows of evenly centred blocks.
- **Product grid:** 2 columns on mobile, 3 from `md`, 4 from `xl`. Gaps are tight (`gap-x-3`) so images read as one surface, with `gap-y-12` between rows.

### Breakpoints

Use Tailwind's defaults, mobile-first: `sm` 640, `md` 768, `lg` 1024, `xl` 1280, `2xl` 1536. Design and test at 375, 768, 1024 and 1440.

### Shape, elevation and motion

- **Corners:** photographs, cards, dialogs and form fields are square (`--radius-control` and `--radius-card` are 0). Buttons, category tabs, filter selects, size options, chips and floating tags use `rounded-pill`. Colour swatches are circles.
- **Lines:** 1px hairlines (`border-border`) for dividers and accordions. Outline pills use `border-border` or `border-text`.
- **Glass:** `glass-dark` (clear, ivory text) is for controls over photography; `glass` (frosted ivory) is available for small floating panels. Never use glass on chrome that content scrolls under. Both have a specular top edge and fall back to opaque surfaces under `prefers-reduced-transparency`. Use glass only on things that float. Never stack glass on glass.
- **Gloss:** primary and danger buttons carry `shadow-lacquer` (top highlight, tinted shadow) over a faint vertical gradient. `sheen` adds a slow band of light across an image when its group is hovered (fine pointers only).
- **Grain:** a fixed, non-interactive noise layer at 5% sits over the storefront (the `paper-grain` utility in `ui.css`, applied to the storefront `<body>`). The admin does not use it: dense data screens stay clean.
- **Elevation:** dialogs use `shadow-overlay`, glass uses `shadow-glass`, and lacquered buttons use `shadow-lacquer`. All shadows are tinted wine or olive, never grey. Content blocks never have shadows.
- **Motion:**
  - Easing is `ease-soft` (cubic-bezier 0.22, 1, 0.36, 1) or `ease-luxe` for large surfaces. Never linear or default ease-in-out.
  - Colour fills on buttons: 500ms; buttons press to 0.98 in 150ms. Underlines (`link-draw`): 600ms. Product image hover zoom (1.045): 1800ms; large tiles (1.04): 2400ms. Sheen: 1400ms. Hover image crossfade: 700ms.
  - Hero: the image settles from 1.08 to 1 over 2.6s (`animate-settle`) and each headline word rises out of a mask (`animate-rise`), 130ms apart.
  - Sections and grids fade up 32px from a 6px blur as they enter the viewport (`Reveal`).
  - `prefers-reduced-motion` turns all of it off globally (in `ui.css`).

## Components

All storefront components live in `apps/web/storefront/src/components/ui/`. They are presentational, typed and server-component safe unless marked *client*.

| Component | File | Variants and states | Rules |
| --- | --- | --- | --- |
| Button / ButtonLink | `button.tsx` | Pills. `primary` (lacquered olive), `secondary` (wine outline, fills on hover), `glass` (clear glass over photography), `link` (drawn underline), `danger`, `inverse` and `inverse-outline`; sizes `sm` (40px), `md` (48px), `lg` (56px); `loading`, `disabled`. `ArrowDisc` adds a trailing arrow in its own small disc that nudges on hover. | One filled action per view. Labels are 13px sentence case ("Add to bag"). `loading` keeps the label, shows a spinner and sets `aria-busy`. Use ButtonLink for navigation only. |
| TextField, TextareaField, SelectField | `field.tsx` | default, hover, focus (2px border), `error`, `disabled`, `required`, `optional` | Always use a visible label, in 12px above the field. Inputs are 16px. Hint and error text are linked through `aria-describedby`, and an error sets `aria-invalid`. Write errors as a fix ("Enter a valid email address."). |
| Checkbox | `checkbox.tsx` | unchecked, checked, error, disabled | Policy and marketing consent are **never pre-checked**. The label may contain a `link-static` link to the Business Policies. |
| OptionGroup | `option-group.tsx` | sizes as 44px outline pills (selected fills wine); colours as swatches with a ring and a name; sold out (dashed outline, struck through, disabled) | Native radios in a fieldset with a legend. A colour is never shown by swatch alone. |
| QuantityStepper (*client*) | `quantity-stepper.tsx` | min, max, disabled ends, controlled (`value`) or uncontrolled | Hairline pill with 44px buttons. The value is announced politely. The server still validates quantity. |
| Accordion | `accordion.tsx` | open, closed | Native `<details>` with hairline dividers and a plus that becomes a minus. Product details, size and fit, delivery, policies. |
| Alert | `alert.tsx` | `quiet` (hairlines, no fill), `info`, `success`, `warning`, `danger`; optional title and action | `danger` uses `role="alert"`; the others use `role="status"`. Use `quiet` for standing notices like the delivery disclosure. |
| Badge / StatusBadge | `badge.tsx`, `status.ts` | tones `neutral`, `success`, `warning`, `danger`, `info`, `brand` | Pill, `eyebrow` text, no dot. Use StatusBadge for contract statuses so labels stay consistent. |
| Price | `price.tsx` | — | Formats integer kobo (₦25,000 or ₦25,000.50). Display only; totals come from the API. |
| Dialog (*client*) | `dialog.tsx` | open, closed | Native `<dialog>`: Esc closes it, focus is trapped and then restored. Square, generous padding, wine-tinted backdrop. Confirmations and short tasks only. |
| Reveal (*client*) | `reveal.tsx` | idle, pending, shown | Fades content up on entering the viewport. Server HTML is always visible, and content already on screen is never hidden. |
| Skeleton, Spinner | `skeleton.tsx`, `spinner.tsx` | — | Skeletons mirror the final layout. Wrap them in `aria-busy="true"` with a visually hidden label. |
| EmptyState | `empty-state.tsx` | optional action | Small mark, a Poiret title, one sentence, one way forward. |
| ProductCard | `product-card.tsx` | default, hover (sheen and slow zoom, or crossfade to `hoverImage`), sold out (glass "Sold out" tag on the image, softened image) | 3:4 image well, then name and price on one line in 13px (stacked on mobile), prices in tabular figures. Sold out is also written after the price, never hidden. Alt text describes the garment. |
| Icons | `icons.tsx` | `SearchIcon`, `BookmarkIcon`, `BagIcon` | Hairline 1px strokes on a 24px grid, shown at 20px inside a 44px target. Always label the control (`aria-label`), never the icon. |
| Logo / LogoMark | `logo.tsx`, `logo-mark.tsx` | `primary`, `wordmark`, `mark` | No horizontal lockup. Horizontal placements use the wordmark. Respect the minimum sizes in BRAND.md. |

### Admin patterns (spec for implementation in `apps/web/admin`)

Build these with the same tokens and the component rules above. Copy storefront component code into the admin rather than importing across apps. Proposing a shared UI package needs engineering-lead approval (AGENTS.md: avoid unnecessary shared packages).

- **Shell:**
  - Left sidebar (240px) on `bg-surface-brand` (olive) with ivory text: wordmark at the top, then Dashboard, Products, Categories, Orders, Policies and Settings as 13px links. The active link uses `link-draw` with `aria-current`.
  - Below `lg` the sidebar collapses to a top bar with a Menu button.
  - The content area is `bg-surface` with `px-8 py-10`.
- **Page header:** title in `text-display-sm`, a 13px muted description, primary action on the right, wrapping below on mobile. A hairline separates it from the content.
- **Data table:**
  - 13px rows, 52px tall. The header row uses `eyebrow` text in `text-text-muted` on ivory, and rows are separated by hairlines. No zebra striping, no cell borders.
  - Sortable headers use `aria-sort`.
  - Row actions sit in the last column (`link` or `sm` buttons).
  - Below `md`, rows become stacked label/value groups separated by hairlines.
  - Each table needs empty, loading (skeleton rows) and error (alert with retry) states.
- **Filters toolbar:** search field, status select and date range, with active filters shown as removable text chips (`eyebrow` plus a close cross).
- **Forms:**
  - Single column up to 720px, grouped into sections with `text-title` headings and hairlines between sections.
  - The sticky footer bar holds Save (primary) and Cancel (`link`).
  - Unsaved-change guard on leave.
- **Destructive and financial actions:**
  - Publishing a policy, refunding, cancelling an order or deleting a product always opens a Dialog that restates the effect and the amount.
  - Refunds also need the amount typed again.
  - The confirm button shows `loading` until the server confirms.
- **Status display:** order, product payment, fulfilment and delivery payment always appear as four separate StatusBadges, never merged.
- **Toast:** short confirmation after a save (`role="status"`), bottom-right, square, `bg-text` with ivory text, dismissed after 5 seconds. Errors use an inline Alert, not a toast.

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

- **Contrast:** WCAG 2.2 AA throughout. Text pairings are listed in BRAND.md and the token tables above, and are checked by `packages/brand/test/brand.test.mjs`. Small type makes contrast more important, not less: 11–13px text is always `text-text` or `text-text-muted`, never `text-text-subtle`.
- **Focus:** a visible 1px focus outline with a 3px offset on every interactive element (`ui.css`). Inputs show a 2px border on focus.
- **Targets:** 44px minimum touch targets on the storefront, including size options and header links, even where the visible text is small.
- **Keyboard:** everything is reachable and operable in a logical order. The first element on every page is a skip link to `#main`.
- **Forms:** a programmatic label for every control, autocomplete attributes on checkout fields, and errors announced and linked to their field.
- **Structure:** landmarks (`header`, `nav`, `main`, `footer`), one `h1` per page and ordered headings.
- **Images:** meaningful alt text on product images, and empty alt on decorative ones. Text over photography sits on a gradient scrim and passes 4.5:1.
- **Money and status:** never rely on colour alone. Prices are announced in full.
- **Motion:** respect `prefers-reduced-motion`. Reveals never hide content without JavaScript.
- **Zoom:** test at 200% zoom and at 320px width with no horizontal scrolling.

## Writing for the interface

Copy should sound like a person who works at Auray, not like generated marketing.

- **No em dashes** in customer-facing copy. Use a full stop or a comma.
- **No three-part lists** used for rhythm ("quiet, considered, and entirely yours"). Say one specific thing.
- **Avoid stock words:** discover, explore, elevate, curated, journey, seamless, effortless, crafted. Prefer plain verbs: shop, see, read, contact.
- **One small label per page at most** (the hero). Do not put a label above every heading.
- **Be concrete:** fabric, fit, delivery and money facts beat adjectives.
- The brand tagline "Timeless. Versatile. You" is approved copy and is exempt.

## Key UI copy

Use these strings exactly so customers and the owner see consistent language:

- **Delivery disclosure** (cart, checkout review, receipt): "Your total covers the products only. Delivery is quoted and paid separately outside this website. We'll contact you with a quote."
- **Announcement bar:** "Delivery is arranged after purchase and quoted separately." On phones: "Delivery quoted after purchase".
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
| Header, footer, shell | all | Thin olive announcement bar. Header: three zones with shop navigation (`eyebrow`) on the left, the centred wordmark, and Search (text), bookmark and bag icons on the right. Clear over the home hero only while the page is at the very top; from the first scroll it is opaque ivory with a hairline and a soft wine shadow. Mobile: menu and search icons on the left, the wordmark in the true centre (equal side columns), saved and bag icons on the right, each a 44px target. The menu panel mirrors that bar (close icon, centred wordmark, bag) and ends with Search and Saved pills. Olive footer with small link columns and a full-width ivory wordmark as the sign-off. | Skip link, nav, full-screen menu with staggered links | COD-388 · Built |
| Home | `/` | Full-bleed hero (full viewport height) whose image settles in, a campaign-scale Poiret headline rising word by word, a glass "Shop the new season" button, and a glass product tag bottom-right (desktop); an editorial split (large statement plus one portrait); two full-bleed category tiles with the name and a glass "Shop now" button over the image; one deep wine section (image plus "Fewer, better pieces."); a "New in" grid of 4 | ProductCard, Reveal, ButtonLink glass and secondary, ArrowDisc | COD-388 · Built |
| Catalogue / category | `/shop`, `/shop/[category]` | Editorial header (small label, large Poiret title on the left, description on the right), category links as pill tabs (horizontal scroll on mobile), then a sticky opaque toolbar: a pill search field, and sort, size, colour and "In stock only" behind a "Filter and sort" toggle on mobile and inline on desktop. Active refinements show as removable chips with "Clear all". Product grid of 12 with "Load more" (cursor); cards show "From" when sizes are priced differently. Every state is a shareable URL. | ProductCard, Skeleton grid, EmptyState (no results, with "Clear filters"), Alert (load more failed, with retry) | COD-392 · Built |
| Search | `/shop?q=` | As catalogue, titled "Results for “…”", sorted by relevance by default. Not indexed (`noindex, follow`). | EmptyState with a clear-filters action | COD-392 · Built |
| Product detail | `/products/[slug]` | Mobile: swipeable images with the next one peeking, then details. Desktop: 7/5 split with images stacked on the left and a narrow sticky info column (`max-w-narrow`) on the right: breadcrumb, name (`text-title`), price ("From" until a size is chosen when sizes differ), colour, sizes as pills with sold-out sizes dashed and struck through, a polite stock status, full-width button, then Accordion (Details, Delivery, Returns and exchanges). "You may also like" from the same category. Product JSON-LD with one offer per variant. "Add to bag" is enabled once an in-stock size is chosen; it confirms in the status line with a "View bag" link and becomes "Add another". Quantity is set in the bag. | OptionGroup sold out, Button disabled, Accordion, product Skeleton | COD-392 · Built |
| Cart | `/cart` | Editorial header, then lines (image, name, colour and size, line total, "each" price when quantity is above 1, pill stepper up to 10, Remove) separated by hairlines. Summary panel: products total, "Delivery: quoted after you order", total to pay now, the delivery disclosure, and full-width "Continue to checkout". Desktop: 8/4 split with a sticky summary. The bag lives in the browser (variant, product, quantity only); names, stock and every price are fetched from the API on each view and after each change. Unavailable lines are greyed with a reason, a warning Alert offers to remove them, and checkout stays disabled until they are gone or while prices refresh. The header bag icon shows a live count. Phones: a sticky bottom bar with the total and "Checkout" stays in reach until the summary scrolls into view. | Price from preview API, Alert warning (unavailable lines) and danger (bag could not be checked, with retry), EmptyState, skeleton | COD-398 · Built |
| Checkout | `/checkout` | Editorial header ("No account needed"), a two-step indicator, then: 1 Details (Contact: name, email, phone; Delivery address: street, optional apartment or landmark, town or city, state with Nigerian state suggestions, optional postal code, country, Nigeria first). Autocomplete hints, visible labels, and a linked error summary on a failed submit. 2 Review and pay: the entered details with "Edit details", the active Business Policies in a scrollable panel (with "Open in a new tab"), an unchecked acceptance box naming the version, then "You pay ₦X now, for the products only" with the delivery disclosure directly above the full-width "Place order and pay". Desktop: 7/5 split with a sticky, server-priced order summary. Phones: the summary folds away at the top ("Show order summary" with the total always visible). Every server outcome has a state: changed policy (new text, acceptance reset), sold-out pieces (back to the bag), validation errors (back to details), already placed (reference and support), in progress, rate limited, payment page not ready ("Continue to payment"). | TextField, SelectField, Checkbox (unchecked), PolicyText, Alert, Button lacquered, OrderSummary | COD-399 · Built |
| Payment return | `/checkout/return` | Reads the private order on the server (never the query string) and shows: confirming (status line with spinner, polls about two minutes, then "Check again" and "Return to payment"), paid (thank-you, order reference, delivery disclosure, the private order link with Copy and "View your order"; the bag is emptied), not completed (bag kept, "Return to your bag"), needs review (contact us), or no payment in this browser. | Spinner, Alert, Button, ButtonLink | COD-399 · Built |
| Receipt / order status | `/receipt/[reference]#t=token` | The token is read once from the fragment, removed from the address bar at once, kept only in memory and sent only as a bearer header (through a server action). "Receipt" once payment is confirmed, otherwise "Order status": order reference title, placed date (Lagos time), four separate status pills (Order, Product payment, Fulfilment, Delivery fee, or "Not quoted yet"), item table with SKU, product total and the delivery disclosure. Print (site chrome hidden) and Download (self-contained HTML, no scripts, no token). "Check for updates" while payment is confirming. Discreet states: link missing, link not working (90-day lifetime, replaced links, contact support for a new one; never says whether the order exists), rate limited or unavailable with retry. `no-store`, `no-referrer`, `noindex` headers. | StatusBadge ×4 (pills), Price, Button, Alert, EmptyState | COD-402 · Built |
| Business Policies | `/policies` | Editorial header with the version as the label and "Published {date}. This is the version you accept when you place an order." Below a hairline: an "On this page" list of section links (sticky on desktop, hidden in print) beside headed prose (`max-w-prose`, 16px light). Only the active published version from the API, re-read at least every minute; no static fallback copy. States: nothing published yet (h1 empty state with "Contact us"), API unavailable (danger Alert with "Try again"). Linked from the footer, mobile menu, product page and checkout. | PolicyText (Markdown subset as React elements, linkable headings), EmptyState, Alert | COD-431 · Built |
| Support / contact | `/support` | Store contact channels from settings in a hairline list, with returns/exchanges guidance (no refund portal) | — | COD-388 · Built (contact data awaits COD-432) |
| Not found / error | `not-found`, `error` | EmptyState with "Back to the shop" | EmptyState | COD-388 · Built |

### Admin (`apps/web/admin`, implemented by Aliyu Mohammed)

| Screen | Layout | Notes | Issue |
| --- | --- | --- | --- |
| Sign in | Centred on ivory: stacked primary logo above, email and password fields, full-width primary button | Error copy never reveals which field was wrong. Rate-limit Alert. | COD-385 / COD-404 |
| Dashboard | Shell, then 4 summary figures (orders awaiting fulfilment, paid today, low stock, on hold) as large numbers with `eyebrow` labels and hairlines between, then the recent orders table | Figures link to filtered lists | COD-404 |
| Products list | Page header with "New product", filters toolbar, data table (image, name, category, price range, stock summary, status) | Low and zero stock use warning and neutral badges | COD-393 |
| Product editor | Form sections: Details, Media (upload grid with reorder and alt text), Variants (size × colour table with price and stock per row), Visibility | Stock edits per variant. Inline errors per row. | COD-393 / COD-394 |
| Categories | Table plus a dialog form | Sort order control | COD-393 |
| Orders list | Filters by order and payment status, then a table (reference, date, customer, total, four status badges) | No raw provider data | COD-400 |
| Order detail | Header (reference, created date), status row (4 badges), items, customer and delivery address, a fulfilment panel (status select, delivery quote, manual delivery-payment status, notes), payment history, refund action | Delivery fields never affect product payment | COD-400 / COD-405 |
| Refund review | Dialog: original charge, refundable amount, retyped amount, reason, confirm | States: requested, pending, succeeded, failed | COD-410 |
| Policies | Version history table, draft editor (Markdown with preview in storefront styles), Publish dialog explaining that it affects future checkouts only | Published versions are read-only | COD-406 |
| Business settings | Form: store name, support email, phone and WhatsApp, support hours shown on storefront and receipts | — | COD-432 |

## Ownership of shared files

| Path | Owner | Notes |
| --- | --- | --- |
| `BRAND.md`, `DESIGN.md`, `packages/brand/**` | Abdul Rasheed (design) | Changes need a PR reviewed by the design owner |
| `apps/web/storefront/**` | Abdul Rasheed | — |
| `apps/web/admin/**` | Aliyu Mohammed | UI follows this document. Ask the design owner about deviations. |
