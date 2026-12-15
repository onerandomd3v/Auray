"use client";

import { useState, type ComponentType, type ReactNode } from "react";
import { AdminShell } from "../components/admin-shell";
import { FilterSelect } from "../components/filter-select";
import { PageHeader } from "../components/page-header";
import { useAnalytics } from "../dashboard/analytics";
import { DateRangePicker } from "../dashboard/date-range-picker";
import {
  Heading,
  Operations,
  Pending,
  Rankings,
  RecentOrders,
  Stock,
  Summary,
  panel,
} from "../dashboard/sections";
import { SalesTrends } from "../dashboard/trends";

type Range = { query: string; days: number };
const periods = {
  today: "Today",
  this_week: "This week",
  this_month: "This month",
  last_7_days: "Last 7 days",
  last_30_days: "Last 30 days",
};
function PeriodPicker({ apply }: { apply: (range: Range) => void }) {
  const [choice, setChoice] = useState("last_30_days");
  const [customRange, setCustomRange] = useState<{ from: string; to: string } | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <fieldset className="m-0 w-full min-w-0 gap-2 border-0 p-0 max-md:flex max-md:flex-nowrap max-md:overflow-x-auto max-md:pb-1 md:grid md:grid-cols-6">
        <legend className="sr-only">Reporting period</legend>
        {Object.entries(periods).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={choice === key}
            onClick={() => {
              setChoice(key);
              apply({ query: "period=" + key, days: 31 });
            }}
            className={`flex min-h-11 shrink-0 items-center justify-center rounded-md border px-1 text-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text max-md:w-32 ${choice === key ? "border-action bg-action font-semibold text-text-inverse" : "border-border bg-white hover:border-action"}`}
          >
            {label}
          </button>
        ))}
        <DateRangePicker
          selected={choice === "custom"}
          onApply={({ from, to }, days) => {
            setChoice("custom");
            setCustomRange({ from, to });
            apply({ query: "from=" + from + "&to=" + to, days });
          }}
        />
      </fieldset>
      {choice === "custom" && customRange && (
        <span className="text-xs text-text-muted">
          {customRange.from} – {customRange.to}
        </span>
      )}
    </div>
  );
}

export function AdminHomePage({ Shell = AdminShell }: { Shell?: ComponentType<{ children: ReactNode }> } = {}) {
  const [range, setRange] = useState<Range>({ query: "period=last_30_days", days: 30 });
  const [grain, setGrain] = useState("");
  const [sort, setSort] = useState("revenue");
  const overview = useAnalytics("overview", range.query);
  const trendQuery = range.query + (grain ? "&grain=" + grain : "");
  const productQuery = range.query + "&sort=" + sort + "&limit=5";
  return (
    <Shell>
      <PageHeader
        showDivider={false}
        title="Business overview"
        description="Monitor your store's performance"
      />
      <div className="grid min-w-0 grid-cols-1 gap-4 text-small">
        <PeriodPicker
          apply={(next) => {
            setRange(next);
            if ((grain === "day" && next.days > 62) || (grain === "week" && next.days > 180)) setGrain("");
          }}
        />
        <section aria-label="Reporting summary" aria-live="polite" className="min-w-0">
          {overview.data ? (
            <Summary overview={overview.data} />
          ) : (
            <Pending name="overview and current orders" request={overview} />
          )}
        </section>
        <section aria-label="Sales trends" className="min-w-0">
          <SalesTrends
            query={trendQuery}
            grain={grain}
            onGrainChange={setGrain}
            periodDays={range.days}
          />
        </section>
        {overview.data && <Operations counts={overview.data.operations} />}
        <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">
          <section className={panel}>
            <Heading title="Best-selling products">
              <div className="ml-auto flex items-center">
                <FilterSelect
                  id="product-sort"
                  label="Rank products by"
                  labelClassName="sr-only"
                  triggerClassName="!w-auto !min-h-10 !justify-end !gap-2 !border-0 !bg-transparent !px-1 !py-1 rounded-none text-small hover:!border-transparent focus-visible:!border-transparent focus-visible:!shadow-none focus-visible:!outline-2 focus-visible:!outline-offset-2 focus-visible:!outline-text"
                  value={sort}
                  onChange={setSort}
                  options={[
                    { value: "revenue", label: "Gross sales" },
                    { value: "units", label: "Purchased units" },
                  ]}
                />
              </div>
            </Heading>
            <Rankings key={productQuery} query={productQuery} />
          </section>
          <Stock />
        </div>
        <RecentOrders />
      </div>
    </Shell>
  );
}
