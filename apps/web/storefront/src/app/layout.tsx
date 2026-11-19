import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { siteUrl } from "../lib/site-url";
import { aileron, poiretOne } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: siteUrl(),
  title: { default: "Auray — Timeless. Versatile. You", template: "%s — Auray" },
  description: "Contemporary clothing designed to be worn for years. Shop the Auray collection online.",
  openGraph: { siteName: "Auray", type: "website" },
};

export const viewport: Viewport = { themeColor: "#ffffe3" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${aileron.variable} ${poiretOne.variable}`}>
      <body className="paper-grain bg-surface font-sans text-text antialiased">{children}</body>
    </html>
  );
}
