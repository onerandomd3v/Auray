import pair from "@auray/brand/images/placeholders/editorial-pair-quilted.webp";
import headwrap from "@auray/brand/images/placeholders/editorial-headwrap-warm.webp";
import profile from "@auray/brand/images/placeholders/editorial-profile-monochrome.webp";
import agbada from "@auray/brand/images/placeholders/menswear-agbada-olive.webp";
import kaftan from "@auray/brand/images/placeholders/menswear-kaftan-monochrome.webp";
import lattice from "@auray/brand/images/placeholders/menswear-lattice-yellow.webp";
import leather from "@auray/brand/images/placeholders/menswear-leather-red.webp";
import suit from "@auray/brand/images/placeholders/menswear-suit-mustard.webp";
import tailoring from "@auray/brand/images/placeholders/menswear-tailoring-sand.webp";
import fan from "@auray/brand/images/placeholders/portrait-fan-mustard.webp";
import rack from "@auray/brand/images/placeholders/rack-black-garments.webp";
import silk from "@auray/brand/images/placeholders/street-silk-blue.webp";
import fabric from "@auray/brand/images/placeholders/texture-print-fabric.webp";
import type { MockImageKey } from "./catalogue";

const images: Record<MockImageKey, { src: string }> = {
  headwrap,
  agbada,
  profile,
  silk,
  fan,
  rack,
  fabric,
  leather,
  tailoring,
  lattice,
  kaftan,
  suit,
  pair,
};

/** Maps mock image keys to the bundled @auray/brand placeholder files. */
export function resolveMockImage(key: MockImageKey): string {
  return images[key].src;
}
