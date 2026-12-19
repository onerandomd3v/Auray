"use client";

import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { countries, countryName, normalizeCountryCode } from "@auray/geography/countries";
import type { Subdivision } from "@auray/geography/subdivisions";
import { describedBy, FieldShell } from "../ui/field";

const inputClass = "h-12 w-full border border-border-strong bg-surface-raised px-4 text-body-lg text-text placeholder:text-text-subtle focus-visible:border-text focus-visible:shadow-[inset_0_0_0_1px_var(--color-text)] focus-visible:outline-none disabled:cursor-not-allowed disabled:bg-surface-sunken aria-invalid:border-danger";

function SearchOptions({ id, label, value, options, disabled, error, hint, placeholder, onChange, onSelect, required, revertUnmatched = false }: {
  id: string; label: string; value: string; options: readonly { value: string; label: string; search?: string }[];
  disabled: boolean; error?: string; hint?: string; placeholder?: string; required?: boolean;
  revertUnmatched?: boolean;
  onChange: (value: string) => void; onSelect: (value: string) => void;
}) {
  const [query, setQuery] = useState(value);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  useEffect(() => setQuery(value), [value]);
  const filtered = useMemo(() => {
    const terms = query.trim().toLocaleLowerCase("en-US").replace(/[._-]+/g, " ").split(/\s+/).filter(Boolean);
    return (terms.length ? options.filter((option) => {
      const text = `${option.label} ${option.search ?? ""}`.toLocaleLowerCase("en-US").replace(/[._-]+/g, " ");
      return terms.every((term) => text.includes(term));
    }) : options).slice(0, 40);
  }, [options, query]);
  function choose(selected: string) {
    const option = options.find(({ value: item }) => item === selected);
    if (!option) return;
    setQuery(option.label);
    setOpen(false);
    onSelect(selected);
  }
  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") { event.preventDefault(); setOpen(true); setActive((index) => Math.min(index + 1, Math.max(0, filtered.length - 1))); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setOpen(true); setActive((index) => Math.max(0, index - 1)); }
    else if (event.key === "Enter" && open && filtered[active]) { event.preventDefault(); choose(filtered[active]!.value); }
    else if (event.key === "Escape") setOpen(false);
  }
  return <FieldShell id={id} label={label} required={required} error={error} hint={hint}>
    <div className="relative">
      <input id={id} className={inputClass} role="combobox" aria-autocomplete="list" aria-expanded={open && filtered.length > 0} aria-controls={`${id}-options`} aria-activedescendant={open && filtered[active] ? `${id}-option-${active}` : undefined} aria-invalid={error ? true : undefined} aria-describedby={describedBy({ id, hint, error })} autoComplete="off" required={required} disabled={disabled} placeholder={placeholder} value={query}
        onFocus={() => setOpen(true)} onBlur={() => window.setTimeout(() => { setOpen(false); if (revertUnmatched) setQuery(value); }, 100)} onKeyDown={keyDown}
        onChange={(event) => { const text = event.target.value; setQuery(text); setOpen(true); onChange(text); setActive(-1); }} />
      {open && !disabled ? <ul id={`${id}-options`} role="listbox" aria-label={`${label} options`} className="absolute z-20 mt-1 max-h-60 w-full overflow-auto border border-border-strong bg-surface-raised shadow-lg">
        {filtered.map((option, index) => <li id={`${id}-option-${index}`} role="option" aria-selected={index === active} key={option.value} className={index === active ? "bg-surface-sunken" : ""}>
          <button type="button" tabIndex={-1} className="min-h-11 w-full px-4 py-2 text-left text-small text-text" onMouseDown={(event) => event.preventDefault()} onClick={() => choose(option.value)}>{option.label}</button>
        </li>)}
        {!filtered.length ? <li role="status" className="px-4 py-3 text-caption text-text-muted">No matches. Continue typing.</li> : null}
      </ul> : null}
    </div>
  </FieldShell>;
}

export function CountrySelector({ code, disabled, error, onChange }: { code: string; disabled: boolean; error?: string; onChange: (code: string) => void }) {
  const options = useMemo(() => {
    const all = countries.map(({ code: value, name }) => ({ value, label: name, search: value }));
    const nigeria = all.find(({ value }) => value === "NG");
    return nigeria ? [nigeria, ...all.filter(({ value }) => value !== "NG")] : all;
  }, []);
  return <SearchOptions id="checkout-country" label="Country" value={countryName(code)} options={options} disabled={disabled} error={error} required placeholder="Search countries" onChange={() => {}} onSelect={onChange} revertUnmatched />;
}

export function SubdivisionSelector({ country, value, disabled, error, onChange, onRequiredChange }: { country: string; value: string; disabled: boolean; error?: string; onChange: (value: string) => void; onRequiredChange?: (required: boolean) => void }) {
  const [options, setOptions] = useState<readonly Subdivision[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasApplicableOptions, setHasApplicableOptions] = useState<boolean | null>(null);
  useEffect(() => {
    let current = true;
    setOptions([]);
    setHasApplicableOptions(null);
    if (!normalizeCountryCode(country)) return () => { current = false; };
    setLoading(true);
    fetch(`/api/geography/${encodeURIComponent(country)}`, { cache: "force-cache" })
      .then((response) => response.ok ? response.json() as Promise<{ subdivisions: Subdivision[]; hasSubdivisions: boolean }> : { subdivisions: [], hasSubdivisions: true })
      .then((result) => { if (current) { setOptions(Array.isArray(result.subdivisions) ? result.subdivisions : []); setHasApplicableOptions(result.hasSubdivisions); } })
      .catch(() => { if (current) setOptions([]); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [country]);
  const choices = useMemo(() => options.map((entry) => ({ value: entry.name, label: entry.parent === country || entry.parent.startsWith(`${country}-`) ? entry.name : `${entry.name} (${entry.parent})`, search: `${entry.name} ${entry.code} ${entry.parent}` })), [country, options]);
  const option = choices.find(({ value: item }) => item === value);
  useEffect(() => onRequiredChange?.(hasApplicableOptions !== false), [hasApplicableOptions, onRequiredChange]);
  return <SearchOptions id="checkout-state" label="State or region" value={option?.label ?? value} options={choices} disabled={disabled} error={error} required={hasApplicableOptions !== false} placeholder={loading ? "Loading regions…" : "Search or enter a region"} hint="Choose a listed region or enter the name used by your address." onChange={onChange} onSelect={onChange} />;
}
