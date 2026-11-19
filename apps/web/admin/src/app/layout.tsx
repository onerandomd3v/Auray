import type { Metadata } from "next";
import type { ReactNode } from "react";
import { aileron, poiretOne } from "./fonts";
import "./globals.css";
import "./admin.css";

export const metadata: Metadata = {
  title: "Auray Admin",
  description: "Auray owner catalogue management.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${aileron.variable} ${poiretOne.variable}`}>
      <body className="bg-ivory font-sans text-wine antialiased">{children}</body>
    </html>
  );
}
