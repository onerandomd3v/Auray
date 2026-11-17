import primary from "@auray/brand/logos/auray-primary-currentcolor.svg";
import wordmark from "@auray/brand/logos/auray-wordmark-currentcolor.svg";
import mark from "@auray/brand/logos/auray-mark-currentcolor.svg";
import { cx } from "./cx";

// There is no horizontal lockup (BRAND.md → Logo): horizontal placements use the wordmark.
const files = { primary, wordmark, mark } as const;
type StaticSvg = { src: string; width: number; height: number };

type LogoProps = {
  variant?: keyof typeof files;
  /** Rendered width in px, or "fluid" to fill the container width. Respect BRAND.md minimum sizes. */
  width: number | "fluid";
  className?: string;
  label?: string;
};

/**
 * Logo from @auray/brand, coloured with `currentColor` through a CSS mask so one file serves
 * olive, wine and ivory. Set the colour with a text utility, e.g. `text-olive`.
 */
export function Logo({ variant = "wordmark", width, className, label = "auray" }: LogoProps) {
  const file = files[variant] as StaticSvg;
  const size =
    width === "fluid"
      ? { width: "100%", aspectRatio: `${file.width} / ${file.height}` }
      : { width, height: Math.round((width * file.height) / file.width) };
  return (
    <span
      role="img"
      aria-label={label}
      className={cx(width === "fluid" ? "block" : "inline-block", "shrink-0 bg-current", className)}
      style={{
        ...size,
        maskImage: `url(${file.src})`,
        WebkitMaskImage: `url(${file.src})`,
        maskSize: "contain",
        WebkitMaskSize: "contain",
        maskRepeat: "no-repeat",
        WebkitMaskRepeat: "no-repeat",
      }}
    />
  );
}
