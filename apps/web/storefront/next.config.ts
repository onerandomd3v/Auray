import type { NextConfig } from "next";

// Product images are served from the R2 media origin in live mode; mock images are bundled locally.
const mediaOrigin = process.env.AURAY_MEDIA_ORIGIN ? new URL(process.env.AURAY_MEDIA_ORIGIN) : null;

const config: NextConfig = {
  output: "standalone",
  images: {
    remotePatterns: mediaOrigin
      ? [{ protocol: mediaOrigin.protocol.replace(":", "") as "http" | "https", hostname: mediaOrigin.hostname, pathname: "/**" }]
      : [],
  },
};

export default config;
