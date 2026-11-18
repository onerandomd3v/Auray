import type { Metadata } from "next";
import type { ReactNode } from "react";
import { siteUrl } from "../lib/site-url";
import { aileron, poiretOne } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: siteUrl(),
  title: "Auray Storefront",
  description: "Customer website foundation. Product catalogue and checkout are not implemented yet.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${aileron.variable} ${poiretOne.variable}`}>
      <body className="bg-ivory font-sans text-wine antialiased">{children}</body>
    </html>
  );
}
