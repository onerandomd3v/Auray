import headwrap from "@auray/brand/images/placeholders/editorial-headwrap-warm.webp";
import agbada from "@auray/brand/images/placeholders/menswear-agbada-olive.webp";
import profile from "@auray/brand/images/placeholders/editorial-profile-monochrome.webp";
import silk from "@auray/brand/images/placeholders/street-silk-blue.webp";
import fan from "@auray/brand/images/placeholders/portrait-fan-mustard.webp";
import rack from "@auray/brand/images/placeholders/rack-black-garments.webp";
import fabric from "@auray/brand/images/placeholders/texture-print-fabric.webp";
import type { MockImageKey } from "./catalogue";

const images: Record<MockImageKey, { src: string }> = { headwrap, agbada, profile, silk, fan, rack, fabric };

/** Maps mock image keys to the bundled @auray/brand placeholder files. */
export function resolveMockImage(key: MockImageKey): string {
  return images[key].src;
}
