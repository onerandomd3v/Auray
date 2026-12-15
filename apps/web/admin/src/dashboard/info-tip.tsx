"use client";

import { Info } from "lucide-react";
import { useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

type Position = { left: number; top: number; width: number };

export function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const root = useRef<HTMLSpanElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<Position | null>(null);

  useEffect(() => {
    if (!position) return;
    const closeOutside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node) && !popup.current?.contains(event.target as Node)) setPosition(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPosition(null);
    };
    const closeOnViewportChange = () => setPosition(null);
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    window.addEventListener("scroll", closeOnViewportChange, true);
    window.addEventListener("resize", closeOnViewportChange);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
      window.removeEventListener("scroll", closeOnViewportChange, true);
      window.removeEventListener("resize", closeOnViewportChange);
    };
  }, [position]);

  function toggle(event: MouseEvent<HTMLButtonElement>) {
    if (position) {
      setPosition(null);
      return;
    }
    const bounds = event.currentTarget.getBoundingClientRect();
    const width = Math.min(288, window.innerWidth - 24);
    const left = Math.max(12, Math.min(bounds.left, window.innerWidth - width - 12));
    const estimatedHeight = 160;
    const top =
      bounds.bottom + estimatedHeight + 8 <= window.innerHeight - 12
        ? bounds.bottom + 8
        : Math.max(12, bounds.top - estimatedHeight - 8);
    setPosition({ left, top, width });
  }

  return (
    <>
      <span ref={root} className="inline-flex align-middle">
      <button
        type="button"
        aria-label={`More about ${label}`}
        aria-expanded={Boolean(position)}
        aria-controls={id}
        aria-describedby={position ? id : undefined}
        onClick={toggle}
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-text-muted hover:bg-surface-sunken hover:text-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-text"
      >
        <Info aria-hidden="true" size={14} />
      </button>
      </span>
      {position && createPortal(
        <div
          ref={popup}
          id={id}
          role="tooltip"
          className="fixed z-50 rounded-md border border-border bg-white p-3 text-xs font-normal leading-relaxed text-text shadow-overlay"
          style={{ left: position.left, top: position.top, width: position.width }}
        >
          {children}
        </div>,
        document.body,
      )}
    </>
  );
}
