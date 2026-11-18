/**
 * The Auray logomark as inline SVG so it can inherit `currentColor` (e.g. icons, loaders, empty states).
 * Path copied from packages/brand/logos/auray-mark-currentcolor.svg; do not redraw it.
 * For full logos use <Logo>, which renders the files from @auray/brand.
 */
export function LogoMark({ className, title }: { className?: string; title?: string }) {
  return (
    <svg
      viewBox="240.16 50 118.85 103.35"
      className={className}
      fill="currentColor"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M240.16 140.546C240.16 140.546 268.932 89.1266 286.478 57.7711C289.163 52.9713 294.223 50 299.71 50C305.197 50 310.256 52.9713 312.942 57.7711C330.419 89.0044 359.01 140.1 359.01 140.1C353.419 142.703 347.642 144.952 341.704 146.822L308.832 88.0767V153.019C305.616 153.237 302.371 153.349 299.102 153.349C296.244 153.349 293.405 153.264 290.587 153.096V88.0767L257.536 147.144C251.576 145.317 245.775 143.109 240.16 140.546Z"
      />
    </svg>
  );
}
