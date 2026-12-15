"use client";

import Link from "next/link";
import { useState, type ComponentType, type ReactNode } from "react";
import { Package } from "lucide-react";
import { AdminShell } from "../components/admin-shell";
import { Button, ButtonLink } from "../components/button";
import { PageHeader } from "../components/page-header";
import { customDays, today, useAnalytics } from "../dashboard/analytics";
import {
  Heading,
  Operations,
  Pending,
  Rankings,
  RecentOrders,
  Stock,
  Summary,
  control,
  link,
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
  custom: "Custom date range",
};
function PeriodPicker({ apply }: { apply: (range: Range) => void }) {
  const [choice, setChoice] = useState("last_30_days");
  const [error, setError] = useState(false);
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (choice !== "custom") return;
        const form = new FormData(event.currentTarget);
        const from = String(form.get("from")),
          to = String(form.get("to"));
        const days = customDays(from, to);
        setError(!days);
        if (days) apply({ query: "from=" + from + "&to=" + to, days });
      }}
    >
      <label className="grid gap-1">
        Reporting period
        <select
          className={control}
          value={choice}
          onChange={(e) => {
            const key = e.target.value;
            setChoice(key);
            setError(false);
            if (key !== "custom") apply({ query: "period=" + key, days: 31 });
          }}
        >
          {Object.entries(periods).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {choice === "custom" && (
        <>
          <label className="grid min-w-0 gap-1">
            From
            <input className={control} type="date" name="from" required max={today()} />
          </label>
          <label className="grid min-w-0 gap-1">
            To (inclusive)
            <input className={control} type="date" name="to" required max={today()} />
          </label>
          <Button type="submit" variant="secondary">
            Apply dates
          </Button>
          {error && (
            <span role="alert" className="text-danger">
              Choose up to 366 days in order, ending no later than today in Lagos.
            </span>
          )}
        </>
      )}
    </form>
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
        eyebrow="Your store"
        title="Business overview"
        description="Track product sales and customer activity. Delivery charges are excluded."
        actions={
          <ButtonLink href="/products/new">
            <Package aria-hidden="true" size={16} />
            Add product
          </ButtonLink>
        }
      />
      <div className="grid min-w-0 gap-5 text-small">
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
        <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
          <section className={panel}>
            <Heading title="Sales trends">
              <select
                className={control}
                aria-label="Trend interval"
                value={grain}
                onChange={(e) => setGrain(e.target.value)}
              >
                <option value="">Automatic</option>
                <option value="day" disabled={range.days > 62}>
                  Daily
                </option>
                <option value="week" disabled={range.days > 180}>
                  Weekly
                </option>
                <option value="month">Monthly</option>
              </select>
            </Heading>
            <SalesTrends key={trendQuery} query={trendQuery} />
          </section>
          {overview.data && <Operations counts={overview.data.operations} />}
        </div>
        <div className="grid min-w-0 gap-5 xl:grid-cols-2">
          <section className={panel}>
            <Heading title="Best-selling products">
              <select
                className={control}
                aria-label="Rank products by"
                value={sort}
                onChange={(e) => setSort(e.target.value)}
              >
                <option value="revenue">Gross sales</option>
                <option value="units">Purchased units</option>
              </select>
            </Heading>
            <Rankings key={productQuery} query={productQuery} />
          </section>
          <Stock />
        </div>
        <RecentOrders />
        <nav aria-label="Catalogue management" className="flex gap-5">
          <Link className={link} href="/products">
            Products
          </Link>
          <Link className={link} href="/categories">
            Categories
          </Link>
        </nav>
      </div>
    </Shell>
  );
}
