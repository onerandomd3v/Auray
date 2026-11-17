import primary from "@auray/brand/logos/auray-primary-currentcolor.svg";
import horizontal from "@auray/brand/logos/auray-horizontal-currentcolor.svg";
import wordmark from "@auray/brand/logos/auray-wordmark-currentcolor.svg";
import mark from "@auray/brand/logos/auray-mark-currentcolor.svg";
import { cx } from "./cx";

const files = { primary, horizontal, wordmark, mark } as const;
type StaticSvg = { src: string; width: number; height: number };

type LogoProps = {
  variant?: keyof typeof files;
  /** Rendered width in px. Respect BRAND.md minimum sizes. */
  width: number;
  className?: string;
  label?: string;
};

/**
 * Logo from @auray/brand, coloured with `currentColor` through a CSS mask so one file serves
 * olive, wine and ivory. Set the colour with a text utility, e.g. `text-olive`.
 */
export function Logo({ variant = "horizontal", width, className, label = "auray" }: LogoProps) {
  const file = files[variant] as StaticSvg;
  const height = Math.round((width * file.height) / file.width);
  return (
    <span
      role="img"
      aria-label={label}
      className={cx("inline-block shrink-0 bg-current", className)}
      style={{
        width,
        height,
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
