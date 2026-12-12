/**
 * Synthetic mock catalogue for building the storefront without the API.
 * Products are placeholders (images from @auray/brand placeholders): never present them as real Auray stock.
 */
import type { Category } from "../../../src/lib/api/types";

export type MockImageKey =
  | "headwrap"
  | "agbada"
  | "profile"
  | "silk"
  | "fan"
  | "rack"
  | "fabric"
  | "leather"
  | "tailoring"
  | "lattice"
  | "kaftan"
  | "suit"
  | "pair";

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
  { slug: "agbada", name: "Agbada", description: "Traditional three-piece attire", parentSlug: "men" },
  { slug: "shirts", name: "Shirts", description: "Tailored shirts and knitwear", parentSlug: "men" },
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
    slug: "lacquered-leather-jacket",
    name: "Lacquered Leather Jacket",
    description: "A boxy jacket in high-shine lacquered leather, with a stand collar and flap pockets.",
    category: "outerwear",
    images: [{ key: "leather", alt: "Man in a glossy red leather jacket against a deep teal backdrop" }],
    colours: [{ color: "Oxblood", colorCode: "#7A1426" }],
    sizes: ["S", "M", "L", "XL"],
    priceKobo: 14500000,
    soldOut: ["S/Oxblood"],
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
    slug: "olive-agbada",
    name: "Olive Agbada",
    description: "Hand-finished three-piece agbada in olive check, with an embroidered neckline.",
    category: "agbada",
    images: [{ key: "agbada", alt: "Man in an olive check agbada holding a carved cane" }],
    colours: [{ color: "Olive", colorCode: "#636B2F" }],
    sizes: ["M", "L", "XL"],
    priceKobo: 12000000,
    priceBySize: { XL: 13500000 },
    soldOut: ["XL/Olive"],
  },
  {
    slug: "quilted-collar-jacket",
    name: "Quilted Collar Jacket",
    description: "Cropped jacket in quilted cotton sateen with a wide scalloped collar. Made to fit men and women.",
    category: "outerwear",
    images: [{ key: "pair", alt: "Man in a quilted beige jacket and tie beside a woman in a black coat and gele" }],
    colours: [{ color: "Stone", colorCode: "#CDBA9E" }],
    sizes: ["XS", "S", "M", "L", "XL"],
    priceKobo: 9600000,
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
    slug: "wide-pleated-trousers",
    name: "Wide Pleated Trousers",
    description: "High-rise trousers with deep front pleats and a full, fluid leg, worn with a tucked shirt.",
    category: "men",
    images: [{ key: "tailoring", alt: "Two men in tailored shirts and wide pleated trousers against a curved metal wall" }],
    colours: [
      { color: "Sand", colorCode: "#C2A98A" },
      { color: "Charcoal", colorCode: "#3A3A3A" },
    ],
    sizes: ["S", "M", "L", "XL"],
    priceKobo: 4200000,
    soldOut: ["S/Charcoal"],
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
    slug: "lattice-knit-shirt",
    name: "Lattice Knit Shirt",
    description: "Long-sleeve shirt with a raised lattice knit over a fine black base. Wear it buttoned or open.",
    category: "shirts",
    images: [{ key: "lattice", alt: "Man in a black shirt with a yellow lattice knit, seated among branches" }],
    colours: [{ color: "Black and yellow", colorCode: "#E2C024" }],
    sizes: ["M", "L", "XL"],
    priceKobo: 3600000,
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
    slug: "mustard-corduroy-blazer",
    name: "Mustard Corduroy Blazer",
    description: "Relaxed single-breasted blazer in fine-wale corduroy, cut long with soft shoulders.",
    category: "men",
    images: [{ key: "suit", alt: "Man in a mustard corduroy blazer, one arm raised, in warm evening light" }],
    colours: [{ color: "Mustard", colorCode: "#C08A2A" }],
    sizes: ["M", "L", "XL"],
    priceKobo: 8900000,
    soldOut: ["XL/Mustard"],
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
    slug: "ivory-embroidered-kaftan",
    name: "Ivory Embroidered Kaftan",
    description: "Flowing kaftan and trouser set in ivory cotton, with tonal embroidery at the chest.",
    category: "men",
    images: [{ key: "kaftan", alt: "Black and white photo of a man seated in a flowing embroidered kaftan" }],
    colours: [{ color: "Ivory", colorCode: "#F4F1E4" }],
    sizes: ["M", "L", "XL"],
    priceKobo: 7400000,
  },
];
