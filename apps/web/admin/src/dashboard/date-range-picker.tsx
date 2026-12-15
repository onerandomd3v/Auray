"use client";

import { useId, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, CalendarDays } from "lucide-react";
import { Button } from "../components/button";
import { Dialog } from "../components/dialog";
import { customDays, today } from "./analytics";

type Range = { from: string; to: string };
const weekday = new Intl.DateTimeFormat("en", { weekday: "short", timeZone: "UTC" });
const monthLabel = new Intl.DateTimeFormat("en-NG", { month: "long", year: "numeric", timeZone: "UTC" });
function isoDate(year: number, month: number, day: number) {
  return new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
}
function pretty(date: string | null) {
  if (!date) return "Select a date";
  return new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeZone: "UTC" }).format(
    new Date(date + "T00:00:00Z"),
  );
}

export function DateRangePicker({
  onApply,
  selected = false,
}: {
  onApply: (range: Range, days: number) => void;
  selected?: boolean;
}) {
  const titleId = useId();
  const maxDate = today();
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(() => {
    const now = new Date(maxDate + "T00:00:00Z");
    return { year: now.getUTCFullYear(), month: now.getUTCMonth() };
  });
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [selecting, setSelecting] = useState<"from" | "to">("from");
  const [error, setError] = useState("");
  const cells = useMemo(() => {
    const first = new Date(Date.UTC(month.year, month.month, 1)).getUTCDay();
    const offset = (first + 6) % 7;
    const count = new Date(Date.UTC(month.year, month.month + 1, 0)).getUTCDate();
    return Array.from({ length: Math.ceil((offset + count) / 7) * 7 }, (_, i) => {
      const day = i - offset + 1;
      return day < 1 || day > count ? null : isoDate(month.year, month.month, day);
    });
  }, [month]);
  function choose(date: string) {
    if (selecting === "from") {
      setFrom(date);
      setTo("");
      setSelecting("to");
      setError("");
      return;
    }
    if (date < from) {
      setFrom(date);
      setTo("");
      setError("End date must be on or after the start date.");
      return;
    }
    setTo(date);
    setError("");
  }
  function apply() {
    const days = customDays(from, to);
    if (!days) {
      setError("Choose an ordered range of up to 366 days ending today or earlier.");
      return;
    }
    onApply({ from, to }, days);
    setOpen(false);
  }
  const heading = new Date(Date.UTC(month.year, month.month, 1));
  return (
    <>
      <Button
        variant={selected ? "primary" : "secondary"}
        aria-pressed={selected}
        className="w-full shrink-0 rounded-md px-1 max-md:w-32"
        onClick={() => {
          setError("");
          setOpen(true);
        }}
      >
        <CalendarDays aria-hidden="true" size={16} /> Choose dates
      </Button>
      <Dialog open={open} labelledBy={titleId} onCancel={() => setOpen(false)} className="rounded-lg shadow-overlay">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id={titleId} className="m-0 text-lg font-semibold">
              Custom date range
            </h2>
            <p className="mt-1 text-small text-text-muted">Choose a start and end date.</p>
          </div>
          <Button variant="quiet" className="rounded-md px-3" onClick={() => setOpen(false)}>
            Close
          </Button>
        </div>
        <div className="mt-5 grid grid-cols-2 gap-2">
          {(["from", "to"] as const).map((part) => (
            <button
              key={part}
              type="button"
              aria-pressed={selecting === part}
              onClick={() => setSelecting(part)}
              className={`rounded-md border p-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text ${selecting === part ? "border-action bg-surface-sunken" : "border-border bg-white"}`}
            >
              <span className="block text-xs text-text-muted">{part === "from" ? "Start date" : "End date"}</span>
              <strong>{pretty(part === "from" ? from : to)}</strong>
            </button>
          ))}
        </div>
        <div className="mt-4 flex items-center justify-between">
          <Button
            variant="secondary"
            className="rounded-md px-3"
            aria-label="Previous month"
            onClick={() =>
              setMonth(({ year, month }) => (month ? { year, month: month - 1 } : { year: year - 1, month: 11 }))
            }
          >
            <ChevronLeft size={18} />
          </Button>
          <h3 className="m-0 text-base font-semibold">{monthLabel.format(heading)}</h3>
          <Button
            variant="secondary"
            className="rounded-md px-3"
            aria-label="Next month"
            disabled={isoDate(month.year, month.month + 1, 1) > maxDate}
            onClick={() =>
              setMonth(({ year, month }) => (month === 11 ? { year: year + 1, month: 0 } : { year, month: month + 1 }))
            }
          >
            <ChevronRight size={18} />
          </Button>
        </div>
        <div className="mt-3 grid grid-cols-7 gap-1 text-center text-xs text-text-muted">
          {Array.from({ length: 7 }, (_, i) => (
            <span key={i} className="py-2">
              {weekday.format(new Date(Date.UTC(2024, 0, 1 + i)))}
            </span>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-1" role="group" aria-label={monthLabel.format(heading)}>
          {cells.map((date, i) =>
            date ? (
              <button
                key={date}
                type="button"
                aria-label={pretty(date)}
                aria-pressed={date === from || date === to}
                disabled={date > maxDate}
                onClick={() => choose(date)}
                className={`min-h-10 rounded-md border text-small tabular-nums focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-text disabled:cursor-not-allowed disabled:opacity-30 ${date === from || date === to ? "border-action bg-action font-semibold text-text-inverse" : from && to && date > from && date < to ? "border-transparent bg-surface-sunken" : "border-transparent hover:border-border hover:bg-surface-sunken"}`}
              >
                {Number(date.slice(-2))}
              </button>
            ) : (
              <span key={`blank-${i}`} aria-hidden="true" />
            ),
          )}
        </div>
        {error && (
          <p role="alert" className="text-small text-danger">
            {error}
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" className="rounded-md" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button className="rounded-md" onClick={apply} disabled={!from || !to}>
            Apply range
          </Button>
        </div>
      </Dialog>
    </>
  );
}
