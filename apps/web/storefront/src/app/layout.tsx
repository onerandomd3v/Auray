import type { Metadata } from "next";
import type { ReactNode } from "react";
import { aileron, poiretOne } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"),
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
