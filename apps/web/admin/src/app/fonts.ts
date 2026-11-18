import localFont from "next/font/local";

// Self-hosted brand fonts from @auray/brand (see /BRAND.md → Typography).
export const aileron = localFont({
  variable: "--font-aileron",
  display: "swap",
  src: [
    { path: "../../../../../packages/brand/fonts/aileron/Aileron-Light.woff2", weight: "300", style: "normal" },
    { path: "../../../../../packages/brand/fonts/aileron/Aileron-Regular.woff2", weight: "400", style: "normal" },
    { path: "../../../../../packages/brand/fonts/aileron/Aileron-Italic.woff2", weight: "400", style: "italic" },
    { path: "../../../../../packages/brand/fonts/aileron/Aileron-SemiBold.woff2", weight: "600", style: "normal" },
    { path: "../../../../../packages/brand/fonts/aileron/Aileron-Bold.woff2", weight: "700", style: "normal" },
  ],
});

export const poiretOne = localFont({
  variable: "--font-poiret-one",
  display: "swap",
  src: [{ path: "../../../../../packages/brand/fonts/poiret-one/PoiretOne-Regular.woff2", weight: "400", style: "normal" }],
});
