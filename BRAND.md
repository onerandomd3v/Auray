# Auray brand

This file is the source of truth for Auray's identity. `DESIGN.md` builds the product UI on top of it and must not redefine these values. Brand assets live in the `@auray/brand` workspace package (`packages/brand/`).

**Owner:** Abdul Rasheed Brimah, product and brand designer. Changes to anything here need the designer's sign-off and the client's approval.
**Status:** approved and locked. The client signed off the brand identity: logo family, olive-led palette, typography and presentation.

## Identity

Auray is a contemporary fashion label. Its clothing is meant to outlive trends: clean lines, considered fabrics and an understated luxury that moves with the wearer from day to night and season to season.

- **Tagline:** Timeless. Versatile. You
- **Personality:** quiet confidence, elegance, versatility, craft and individuality.
- **Name:** always written in lowercase as **auray** inside the logo. In running text, write **Auray**.

## Asset map

| Asset | Path |
| --- | --- |
| Brand tokens (Tailwind v4 `@theme`) | `packages/brand/tokens.css` |
| Logo files (SVG) | `packages/brand/logos/` |
| App icon (SVG) | `packages/brand/icons/icon.svg` |
| PWA icons | `packages/brand/icons/icon-192.png`, `packages/brand/icons/icon-512.png` |
| Apple touch icon | `packages/brand/icons/apple-touch-icon.png` |
| Favicon (16, 32 and 48 px) | `packages/brand/icons/favicon.ico` |
| Social preview / OG image (1200×630) | `packages/brand/icons/og-image.png` |
| Display font, Poiret One (SIL OFL 1.1) | `packages/brand/fonts/poiret-one/` |
| Body font, Aileron (No Rights Reserved) | `packages/brand/fonts/aileron/` |
| Placeholder photography and credits | `packages/brand/images/placeholders/` |

The storefront uses copies of the icons through Next.js file conventions in `apps/web/storefront/src/app/` (`icon.svg`, `apple-icon.png`, `favicon.ico`, `opengraph-image.png`). The admin uses the same icons in `apps/web/admin/src/app/` but no social image.

The UI is designed directly in code, so this repository is the design source. The logo SVGs above are the editable vector masters. Keep layered source files (PSD, AI, FIG) out of this repository.

## Logo

Every version comes in `olive`, `wine`, `ivory` and `currentcolor` (which inherits CSS `color`). File names follow `auray-<version>-<colour>.svg`.

| Version | File | Use |
| --- | --- | --- |
| Primary (stacked) | `auray-primary-*.svg` | Brand moments with vertical room: packaging, hero and sign-off screens, social avatars at large sizes. |
| Wordmark | `auray-wordmark-*.svg` | **Every horizontal placement:** website header and footer, email headers, receipts, labels, wide and short spaces. |
| Logomark | `auray-mark-*.svg` | Icons, favicons, avatars, patterns, small spaces and labels. |

**There is no horizontal lockup.** The mark is a vertical symbol: an upward arrow drawn to rise above the word. Its strokes are about four times heavier than the wordmark's. Placed beside the all-lowercase wordmark, which has no capital height to align to, it either floats or reads as an arrow character ("↑auray"), and the weight clash splits the logo in two. Where the mark and wordmark appear together, use the stacked primary logo. Where space is horizontal, use the wordmark alone.

**Colour pairings.** Logos lead in olive.

| Background | Logo colour |
| --- | --- |
| Ivory | Olive. Wine is the alternative. |
| Olive | Ivory |
| Wine | Ivory |

**Clear space.** Keep a margin of **x** on every side, where x is the height of the lowercase "a" in the wordmark. Nothing may sit inside it: text, other images or the edge of the page.

**Minimum sizes**

| Version | Digital | Print |
| --- | --- | --- |
| Primary | 150 px wide | 25 mm |
| Wordmark | 96 px wide | 20 mm |
| Logomark | 36 px wide | 8 mm |

Favicons are the only exception, because they put the mark inside a solid olive tile.

**Don't:**
- Stretch, skew, rotate or outline the logo.
- Rebuild the wordmark from a font.
- Change the spacing between the mark and the wordmark in the stacked logo.
- Place the mark beside the wordmark to make a horizontal lockup.
- Add effects such as shadows, gradients or glows.
- Use any colour outside the palette.
- Put wine on olive, or olive on wine.
- Place the logo on a busy part of a photograph without enough contrast.

## Colour

| Name | Hex | RGB | CMYK | Role |
| --- | --- | --- | --- | --- |
| Olive Grove (sage) | `#636B2F` | 99 / 107 / 47 | 7 / 0 / 56 / 58 | **Primary.** Logos, large brand surfaces, primary actions. |
| Ivory Silk | `#FFFFE3` | 255 / 255 / 227 | 0 / 0 / 11 / 0 | **Base.** Page backgrounds and space. |
| Royal Wine (burgundy) | `#660033` | 102 / 0 / 51 | 0 / 100 / 50 / 60 | **Support.** Text, lines, details, secondary surfaces. |

**Proportion:** about 60% ivory, 30% olive and 10% wine.

**Text and fine detail sit in wine, not olive.** Olive on ivory reads poorly for small type and thin lines, so it is kept for large shapes, logos and buttons. On olive or wine surfaces, text is ivory.

**Contrast (WCAG 2.2)**

| Foreground on background | Ratio | Allowed use |
| --- | --- | --- |
| Wine on ivory | 12.81 : 1 | All text sizes (AAA). |
| Ivory on wine | 12.81 : 1 | All text sizes (AAA). |
| Ivory on olive | 5.62 : 1 | Body and UI text (AA). |
| Olive on ivory | 5.62 : 1 | Logos, display type of 24 px and up, large shapes. Not for body copy or hairlines. |
| Wine on olive | 2.28 : 1 | **Never.** It fails for text and for UI. |

## Typography

| Role | Typeface | Weights | Use |
| --- | --- | --- | --- |
| Display | **Poiret One** | Regular | Headlines, campaign titles, short statements. Set it at 24 px or larger. Never bold, never all caps, never in long passages. |
| Body / UI | **Aileron** | Light 300, Regular 400, SemiBold 600, Bold 700, Italic | Body copy, product information, labels, buttons, forms, admin. Labels may be uppercase with wide letter-spacing (about 0.2em). |

Both fonts are self-hosted as WOFF2 files. Load them with `next/font/local` in each app's root layout, which exposes `--font-poiret-one` and `--font-aileron`. `tokens.css` maps these to the Tailwind utilities `font-display` and `font-sans`.

## Imagery

- **Art direction:** warm natural light, colour rooted in culture, monochrome for editorial moments, texture and craft in focus. Poses should feel confident and unforced.
- **Product photos** sit on ivory or quiet neutral backgrounds, so the garment is the hero.
- **Overlays:** keep any colour overlay solid and subtle (a wine or olive tint of 40% or less), and never cover faces with text.
- **Alt text:** every image needs alt text that describes the garment, not just "model".
- **Placeholders:** use the images in `packages/brand/images/placeholders/` only for layouts and empty states until the owner supplies real product photography. Never present them as Auray products. Credits are in `CREDITS.md` in the same folder.

## Voice

Calm, confident and warm. Write short, clear sentences. Speak to the customer as "you"; Auray is "we".

| Do | Don't |
| --- | --- |
| "Made to last. Made for you." | "OMG you NEED this!!!" |
| "Delivery is arranged and paid separately — we'll contact you with a quote." | "Shipping fees may apply." |
| "This size is sold out." | "Oops! Something went wrong with stock 😢" |

Be precise about money, payment and delivery. Never imply that delivery is included in the website price.

## Using the brand in code

```css
/* apps/web/<app>/src/app/globals.css */
@import "tailwindcss";
@import "@auray/brand/tokens.css";
```

Both web apps depend on `@auray/brand` (`workspace:*`). Use utilities such as `bg-ivory`, `text-wine`, `bg-olive`, `font-display` and `font-sans`. Never hard-code brand hex values in app code.
