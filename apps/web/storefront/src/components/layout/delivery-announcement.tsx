"use client";

import { usePathname } from "next/navigation";

export function shouldShowDeliveryAnnouncement(pathname: string | null): boolean {
  return pathname !== "/";
}

export function DeliveryAnnouncement() {
  const pathname = usePathname();
  if (!shouldShowDeliveryAnnouncement(pathname)) return null;

  return (
    <p className="eyebrow bg-surface-brand px-5 py-2.5 text-center text-ivory print:hidden">
      <span className="sm:hidden">Delivery quoted after purchase</span>
      <span className="hidden sm:inline">Delivery is arranged after purchase and quoted separately.</span>
    </p>
  );
}
