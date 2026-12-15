"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, X } from "lucide-react";
import type { ReactNode } from "react";

export type FilterSelectOption = { value: string; label: string };

export function FilterSelect({
  id,
  label,
  value,
  options,
  onChange,
  mobileIcon,
  triggerClassName = "",
  labelClassName = "",
}: {
  id: string;
  label: string;
  value: string;
  options: FilterSelectOption[];
  onChange: (value: string) => void;
  mobileIcon?: ReactNode;
  triggerClassName?: string;
  labelClassName?: string;
}) {
  const listId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const desktopList = useRef<HTMLDivElement>(null);
  const mobileDialog = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const [isSmallScreen, setIsSmallScreen] = useState(false);
  const selectedIndex = Math.max(0, options.findIndex((option) => option.value === value));
  const [activeIndex, setActiveIndex] = useState(selectedIndex);
  const selected = options[selectedIndex];

  useEffect(() => {
    const media = typeof window.matchMedia === "function" ? window.matchMedia("(max-width: 639px)") : null;
    const update = () => setIsSmallScreen(media?.matches ?? window.innerWidth <= 639);
    update();
    media?.addEventListener("change", update);
    return () => media?.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (!open) return;
    if (mobileIcon) mobileDialog.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const closeOutside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open, mobileIcon]);

  useEffect(() => {
    if (!open) return;
    const list = isSmallScreen && mobileIcon ? mobileDialog.current : desktopList.current;
    const activeOption = list?.querySelectorAll<HTMLElement>("[role='option']")[activeIndex];
    activeOption?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, isSmallScreen, listId, mobileIcon, open]);

  function dismiss() {
    setOpen(false);
    trigger.current?.focus();
  }

  function choose(index: number) {
    const option = options[index];
    if (!option) return;
    onChange(option.value);
    setOpen(false);
    trigger.current?.focus();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "Escape" && open) {
      event.preventDefault();
      dismiss();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = open
        ? (activeIndex + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length
        : selectedIndex;
      setActiveIndex(next);
      setOpen(true);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (open) choose(activeIndex);
      else { setActiveIndex(selectedIndex); setOpen(true); }
    }
  }

  function handlePanelKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "Escape") return;
    event.preventDefault();
    dismiss();
  }

  function trapMobileFocus(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "Tab") return;
    const targets = Array.from(mobileDialog.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? []);
    if (!targets.length) return;
    const first = targets[0]!;
    const last = targets[targets.length - 1]!;
    if (event.shiftKey && (document.activeElement === first || !mobileDialog.current?.contains(document.activeElement))) {
      event.preventDefault(); last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !mobileDialog.current?.contains(document.activeElement))) {
      event.preventDefault(); first.focus();
    }
  }

  function renderOptions(suffix: string) {
    return options.map((option, index) => <button
      key={option.value}
      id={`${listId}-${suffix}-option-${index}`}
      type="button"
      role="option"
      aria-selected={option.value === value}
      data-active={activeIndex === index || undefined}
      className={`flex min-h-11 w-full items-center px-3 text-left text-small text-text hover:bg-surface-sunken focus-visible:bg-surface-sunken focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-text ${option.value === value || activeIndex === index ? "bg-surface-sunken" : ""}`}
      onMouseEnter={() => setActiveIndex(index)}
      onClick={() => choose(index)}
    >{option.label}</button>);
  }

  return <div ref={root} className="grid min-w-0 content-start gap-1">
    <label className={`text-caption text-text ${mobileIcon ? "max-sm:sr-only" : ""} ${labelClassName}`} htmlFor={id}>{label}</label>
    <div className="relative">
      <button
        ref={trigger}
        id={id}
        type="button"
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${listId} ${listId}-mobile`}
        aria-activedescendant={open ? `${listId}-${isSmallScreen && mobileIcon ? "mobile" : "desktop"}-option-${activeIndex}` : undefined}
        onClick={() => { setActiveIndex(selectedIndex); setOpen((current) => !current); }}
        onKeyDown={handleKeyDown}
        className={`flex min-h-12 w-full items-center justify-between gap-3 border border-border-strong bg-surface-raised px-3 py-2 text-left text-body-lg text-text hover:border-text focus-visible:border-text focus-visible:shadow-[inset_0_0_0_1px_var(--color-text)] focus-visible:outline-none ${mobileIcon ? "max-sm:size-11 max-sm:min-h-11 max-sm:min-w-11 max-sm:justify-center max-sm:px-0" : ""} ${triggerClassName}`}
      >
        {mobileIcon && <span className="hidden max-sm:block">{mobileIcon}</span>}
        <span className={mobileIcon ? "max-sm:sr-only" : ""}>{selected?.label ?? "Select an option"}</span>
        <ChevronDown aria-hidden="true" size={18} className={`shrink-0 text-text ${mobileIcon ? "max-sm:hidden" : ""}`} />
      </button>
      {open && <>
        <div ref={desktopList} id={listId} role="listbox" aria-label={label} onKeyDown={handlePanelKeyDown} className={`absolute inset-x-0 top-full z-30 mt-1 max-h-64 overflow-y-auto border border-border-strong bg-surface-raised p-1 shadow-overlay ${mobileIcon ? "max-sm:hidden" : ""}`}>
          {renderOptions("desktop")}
        </div>
        {mobileIcon && <div className="fixed inset-0 z-50 flex items-end bg-black/45 sm:hidden" onClick={dismiss}>
          <section ref={mobileDialog} role="dialog" aria-modal="true" aria-label={label} onClick={(event) => event.stopPropagation()} onKeyDown={(event) => { handlePanelKeyDown(event); trapMobileFocus(event); }} className="max-h-[75dvh] w-full overflow-y-auto border-t border-border-strong bg-surface-raised p-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-overlay">
            <div className="mb-3 flex items-center justify-between border-b border-border pb-3">
              <h2 className="m-0 font-display text-title font-normal">{label}</h2>
              <button type="button" aria-label={`Close ${label} options`} onClick={dismiss} className="inline-flex size-11 items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text"><X aria-hidden="true" size={18} /></button>
            </div>
            <div id={`${listId}-mobile`} role="listbox" aria-label={label}>
              {renderOptions("mobile")}
            </div>
          </section>
        </div>}
      </>}
    </div>
  </div>;
}
