/**
 * Synthetic mock catalogue for building the storefront without the API.
 * Products are placeholders (images from @auray/brand placeholders): never present them as real Auray stock.
 */
import type { Category } from "../types";

export type MockImageKey = "headwrap" | "agbada" | "profile" | "silk" | "fan" | "rack" | "fabric";

export type MockProductSeed = {
  slug: string;
  name: string;
  description: string;
  category: string;
  images: Array<{ key: MockImageKey; alt: string }>;
  colours: Array<{ color: string; colorCode: string }>;
  sizes: string[];
  priceKobo: number;
  /** Optional per-size price overrides (e.g. larger sizes cost more). */
  priceBySize?: Record<string, number>;
  /** "size/colour" combinations that are out of stock. Use "*" for a sold-out product. */
  soldOut?: string[];
};

export const mockCategories: Category[] = [
  { slug: "women", name: "Women", description: "Statement pieces and everyday elegance", parentSlug: null },
  { slug: "men", name: "Men", description: "Tailoring and traditional wear", parentSlug: null },
  { slug: "outerwear", name: "Outerwear", description: "Coats and layers", parentSlug: null },
  { slug: "essentials", name: "Essentials", description: "Pieces you reach for every day", parentSlug: null },
];

/** Ordered newest first: the mock's publication order. */
export const mockProducts: MockProductSeed[] = [
  {
    slug: "draped-headwrap-set",
    name: "Draped Headwrap Set",
    description: "A sculpted silk-blend headwrap with a structured gold top, cut to be worn together or apart.",
    category: "women",
    images: [{ key: "headwrap", alt: "Model in a sculpted fuchsia headwrap and gold structured top" }],
    colours: [{ color: "Fuchsia", colorCode: "#B0306A" }],
    sizes: ["S", "M", "L"],
    priceKobo: 4500000,
    soldOut: ["L/Fuchsia"],
  },
  {
    slug: "olive-agbada",
    name: "Olive Agbada",
    description: "Hand-finished three-piece agbada in olive check, with an embroidered neckline.",
    category: "men",
    images: [{ key: "agbada", alt: "Man in an olive check agbada holding a carved cane" }],
    colours: [{ color: "Olive", colorCode: "#636B2F" }],
    sizes: ["M", "L", "XL"],
    priceKobo: 12000000,
    priceBySize: { XL: 13500000 },
    soldOut: ["XL/Olive"],
  },
  {
    slug: "silk-statement-coat",
    name: "Silk Statement Coat",
    description: "A fluid duster coat in washed silk that moves with you, lined in printed cotton.",
    category: "outerwear",
    images: [{ key: "silk", alt: "Woman in a flowing blue silk coat on a city street" }],
    colours: [{ color: "Azure", colorCode: "#4C86C6" }],
    sizes: ["S", "M", "L"],
    priceKobo: 9800000,
  },
  {
    slug: "tailored-black-blazer",
    name: "Tailored Black Blazer",
    description: "Single-breasted blazer with a softened shoulder, cut in a mid-weight wool blend.",
    category: "women",
    images: [{ key: "profile", alt: "Black and white profile of a woman in a black blazer and hoop earrings" }],
    colours: [{ color: "Black", colorCode: "#1A1A1A" }],
    sizes: ["XS", "S", "M", "L"],
    priceKobo: 6850050,
    soldOut: ["*"],
  },
  {
    slug: "mustard-statement-top",
    name: "Mustard Statement Top",
    description: "Voluminous balloon-sleeve top in brushed cotton, finished with covered buttons.",
    category: "women",
    images: [{ key: "fan", alt: "Woman in a mustard balloon-sleeve top holding a painted fan" }],
    colours: [
      { color: "Mustard", colorCode: "#D49A1E" },
      { color: "Ivory", colorCode: "#FFFFE3" },
    ],
    sizes: ["S", "M", "L"],
    priceKobo: 3800000,
    soldOut: ["S/Ivory"],
  },
  {
    slug: "essential-black-tee",
    name: "Essential Black Tee",
    description: "Heavyweight cotton tee with a clean neckline and a relaxed fit.",
    category: "essentials",
    images: [{ key: "rack", alt: "Row of black garments on a rail against a white wall" }],
    colours: [{ color: "Black", colorCode: "#1A1A1A" }],
    sizes: ["XS", "S", "M", "L", "XL"],
    priceKobo: 1500000,
  },
  {
    slug: "printed-wrap-scarf",
    name: "Printed Wrap Scarf",
    description: "Oversized scarf in a graphic geometric print, soft enough to wear as a wrap.",
    category: "essentials",
    images: [{ key: "fabric", alt: "Folds of black and white geometric printed fabric" }],
    colours: [{ color: "Monochrome", colorCode: "#E8EBDD" }],
    sizes: ["One size"],
    priceKobo: 1250000,
  },
  {
    slug: "linen-overshirt",
    name: "Linen Overshirt",
    description: "Boxy overshirt in washed linen with patch pockets. An easy layer for warm evenings.",
    category: "men",
    images: [{ key: "rack", alt: "Row of black garments on a rail against a white wall" }],
    colours: [
      { color: "Black", colorCode: "#1A1A1A" },
      { color: "Olive", colorCode: "#636B2F" },
    ],
    sizes: ["M", "L", "XL"],
    priceKobo: 2750000,
    soldOut: ["M/Olive"],
  },
  {
    slug: "sculpted-gold-top",
    name: "Sculpted Gold Top",
    description: "Structured top in metallic jacquard with a wide, folded neckline.",
    category: "women",
    images: [{ key: "headwrap", alt: "Model in a structured gold top and sculpted headwrap" }],
    colours: [{ color: "Gold", colorCode: "#C9A14A" }],
    sizes: ["XS", "S", "M", "L"],
    priceKobo: 2950000,
    soldOut: ["XS/Gold"],
  },
  {
    slug: "pleated-mustard-skirt",
    name: "Pleated Mustard Skirt",
    description: "Knife-pleated midi skirt in brushed cotton with a concealed side zip.",
    category: "women",
    images: [{ key: "fan", alt: "Woman in mustard brushed cotton holding a painted fan" }],
    colours: [{ color: "Mustard", colorCode: "#D49A1E" }],
    sizes: ["S", "M", "L", "XL"],
    priceKobo: 3200000,
  },
  {
    slug: "long-wool-coat",
    name: "Long Wool Coat",
    description: "Ankle-length coat in brushed wool with dropped shoulders and deep pockets.",
    category: "outerwear",
    images: [{ key: "profile", alt: "Black and white profile of a woman in a long dark coat" }],
    colours: [{ color: "Black", colorCode: "#1A1A1A" }],
    sizes: ["S", "M", "L"],
    priceKobo: 11500000,
  },
  {
    slug: "check-kaftan",
    name: "Check Kaftan",
    description: "Lightweight kaftan in olive check with a mandarin collar and side vents.",
    category: "men",
    images: [{ key: "agbada", alt: "Man in an olive check kaftan" }],
    colours: [{ color: "Olive", colorCode: "#636B2F" }],
    sizes: ["M", "L", "XL"],
    priceKobo: 6400000,
  },
  {
    slug: "relaxed-black-trousers",
    name: "Relaxed Black Trousers",
    description: "Wide-leg trousers in a fluid twill with a flat front and side pockets.",
    category: "essentials",
    images: [{ key: "rack", alt: "Black garments hanging on a rail" }],
    colours: [{ color: "Black", colorCode: "#1A1A1A" }],
    sizes: ["XS", "S", "M", "L", "XL"],
    priceKobo: 2200000,
    soldOut: ["XS/Black", "XL/Black"],
  },
  {
    slug: "printed-silk-scarf",
    name: "Printed Silk Scarf",
    description: "Square silk twill scarf in a black and white geometric print, hand-rolled edges.",
    category: "essentials",
    images: [{ key: "fabric", alt: "Black and white geometric printed silk" }],
    colours: [{ color: "Monochrome", colorCode: "#E8EBDD" }],
    sizes: ["One size"],
    priceKobo: 950000,
  },
];
