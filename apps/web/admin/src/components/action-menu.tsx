"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Ellipsis } from "lucide-react";
import { IconButton } from "./button";

export type ActionMenuItem =
  | { label: string; href: string; disabled?: boolean }
  | { label: string; onSelect: () => void; disabled?: boolean };

const itemClass = "flex min-h-11 w-full items-center px-3 text-left text-small text-text no-underline hover:bg-surface-sunken focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text disabled:cursor-not-allowed disabled:text-text-subtle";

export function ActionMenu({ label, items, disabled = false }: { label: string; items: ActionMenuItem[]; disabled?: boolean }) {
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);
  const restoreFocusOnClose = useRef(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      menuRef.current?.querySelector<HTMLElement>("[role='menuitem']:not([aria-disabled='true'])")?.focus();
      return;
    }
    if (wasOpen.current && restoreFocusOnClose.current) triggerRef.current?.focus();
    wasOpen.current = false;
    restoreFocusOnClose.current = false;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePointer);
  }, [open]);

  function closeMenu(restoreFocus: boolean) {
    restoreFocusOnClose.current = restoreFocus;
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }

  function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeMenu(true);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const targets = Array.from(menuRef.current?.querySelectorAll<HTMLElement>("[role='menuitem']:not([aria-disabled='true'])") ?? []);
    if (!targets.length) return;
    event.preventDefault();
    const currentIndex = targets.indexOf(document.activeElement as HTMLElement);
    const nextIndex = event.key === "Home"
      ? 0
      : event.key === "End"
        ? targets.length - 1
        : event.key === "ArrowDown"
          ? (currentIndex + 1) % targets.length
          : (currentIndex <= 0 ? targets.length : currentIndex) - 1;
    targets[nextIndex]?.focus();
  }

  function selectAction(item: ActionMenuItem) {
    if (item.disabled || !("onSelect" in item)) return;
    closeMenu(true);
    item.onSelect();
  }

  return <div ref={rootRef} className="relative inline-flex shrink-0" onBlur={(event) => {
    if (!rootRef.current?.contains(event.relatedTarget as Node | null)) setOpen(false);
  }}>
    <IconButton
      ref={triggerRef}
      label={label}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-controls={id}
      disabled={disabled}
      onClick={() => open ? closeMenu(true) : setOpen(true)}
    >
      <Ellipsis aria-hidden="true" size={18} />
    </IconButton>
    {open && <div ref={menuRef} id={id} role="menu" aria-label={label} onKeyDown={moveFocus} className="absolute right-0 top-full z-30 mt-1 min-w-48 border border-border-strong bg-surface-raised p-1">
      {items.map((item) => "href" in item
        ? <Link key={item.label} role="menuitem" tabIndex={-1} href={item.href} aria-disabled={item.disabled || undefined} className={`${itemClass} ${item.disabled ? "pointer-events-none opacity-60" : ""}`} onClick={() => closeMenu(false)}>
            {item.label}
          </Link>
        : <button key={item.label} type="button" role="menuitem" tabIndex={-1} disabled={item.disabled} className={itemClass} onClick={() => selectAction(item)}>
            {item.label}
          </button>)}
    </div>}
  </div>;
}
