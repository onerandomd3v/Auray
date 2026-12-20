import type { NextConfig } from "next";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const workspaceRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

// Product images are served from the R2 media origin in live mode; mock images are bundled locally.
const mediaOrigin = process.env.AURAY_MEDIA_ORIGIN ? new URL(process.env.AURAY_MEDIA_ORIGIN) : null;

// Private pages (checkout, payment return, receipts, customer orders) carry private state:
// never cache them anywhere, never send a referrer from them, never index them.
const privateHeaders = [
  { key: "Cache-Control", value: "no-store, max-age=0" },
  { key: "Pragma", value: "no-cache" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
];

const config: NextConfig = {
  output: "standalone",
  // Tells MediaImage whether remote product photos can go through the image optimiser (see media-image.tsx).
  env: { NEXT_PUBLIC_MEDIA_OPTIMIZED: mediaOrigin ? "1" : "" },
  outputFileTracingRoot: workspaceRoot,
  async headers() {
    return [
      { source: "/checkout/:path*", headers: privateHeaders },
      { source: "/checkout", headers: privateHeaders },
      { source: "/receipt/:path*", headers: privateHeaders },
      { source: "/orders/:path*", headers: privateHeaders },
      { source: "/orders", headers: privateHeaders },
    ];
  },
  images: {
    remotePatterns: mediaOrigin
      ? [{ protocol: mediaOrigin.protocol.replace(":", "") as "http" | "https", hostname: mediaOrigin.hostname, pathname: "/**" }]
      : [],
  },
};

export default config;
