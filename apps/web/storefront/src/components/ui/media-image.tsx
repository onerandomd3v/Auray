import Image, { type ImageProps } from "next/image";

/** Set at build time by next.config.ts when AURAY_MEDIA_ORIGIN is configured. */
const remoteOptimized = process.env.NEXT_PUBLIC_MEDIA_OPTIMIZED === "1";

/**
 * next/image for product media. Bundled images are always optimised. Remote product photos (the R2 media
 * origin) are optimised only when AURAY_MEDIA_ORIGIN was set at build time; otherwise they are served as-is,
 * because next/image refuses unknown hosts and the page would fail instead of showing the photo.
 */
export function MediaImage({ unoptimized, ...props }: ImageProps) {
  const remote = typeof props.src === "string" && /^https?:\/\//i.test(props.src);
  // alt is required by ImageProps and passed through with the rest of the props.
  return <Image {...props} unoptimized={unoptimized ?? (remote && !remoteOptimized)} />;
}
