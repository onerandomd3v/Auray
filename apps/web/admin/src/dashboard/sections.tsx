import Link from "next/link";
import type { ReactNode } from "react";
import { Package, RotateCcw, ShoppingBag, Tags, Truck } from "lucide-react";
import { Badge, Feedback, LoadingState } from "../components/feedback";
import { Button } from "../components/button";
import { DataTable } from "../components/data-table";
import { badgeTone, statusLabel } from "../orders/presentation";
import { lagos, naira, useAnalytics, type Overview, type Metric } from "./analytics";

export const control =
  "min-h-10 min-w-0 max-w-full rounded-md border border-border bg-white px-3 text-small focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text";
export const panel = "min-w-0 rounded-lg border border-border bg-white p-4 sm:p-5";
export const link =
  "underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text";
export function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
      <h2 className="m-0 text-base font-semibold">{title}</h2>
      {children}
    </div>
  );
}
export function Pending({ name, request }: { name: string; request: { failed: boolean; retry: () => void } }) {
  return request.failed ? (
    <Feedback
      title={"Could not load " + name}
      action={
        <Button variant="secondary" onClick={request.retry}>
          Retry
        </Button>
      }
    />
  ) : (
    <LoadingState label={"Loading " + name} />
  );
}
function value(v: Metric["value"]) {
  return v === null ? "—" : typeof v === "string" ? naira(v) : v.toLocaleString("en-NG");
}
function comparisonLabel(key: Overview["period"]["key"]) {
  switch (key) {
    case "today":
      return "previous day";
    case "this_week":
      return "previous week";
    case "this_month":
      return "previous month";
    case "last_7_days":
      return "previous 7 days";
    case "last_30_days":
      return "previous 30 days";
    case "custom":
      return "previous period";
  }
}
function Card({ label, metric }: { label: string; metric?: Metric }) {
  const unchanged = metric?.previous !== null && metric?.previous === metric?.value;
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-white p-3 [overflow-wrap:anywhere] sm:p-4">
      <span className="text-text-muted max-sm:min-h-[2lh]">{label}</span>
      <strong className="text-lg font-semibold leading-tight tabular-nums sm:text-2xl">
        {metric ? value(metric.value) : "Unavailable"}
      </strong>
      {metric ? (
        <div className="mt-auto flex flex-wrap items-baseline gap-x-2 text-xs text-text-muted max-sm:flex-col">
          {unchanged ? (
            "No change"
          ) : metric.changePercent !== null ? (
            <b
              className={
                metric.changePercent < 0 ? "text-danger" : metric.changePercent > 0 ? "text-success" : "text-text-muted"
              }
            >
              {metric.changePercent.toLocaleString("en-NG", { signDisplay: "exceptZero", maximumFractionDigits: 2 })}%
            </b>
          ) : metric.changeReason === "no_eligible_orders" ? (
            "No paid orders"
          ) : metric.previous === null ? (
            "No previous value"
          ) : metric.changeReason === "zero_baseline" ? (
            "Zero baseline"
          ) : (
            "No comparison"
          )}
          {!unchanged && metric.previous !== null && <div>Previous {value(metric.previous)}</div>}
        </div>
      ) : (
        <span>Customer reads disabled</span>
      )}
    </div>
  );
}

export function Summary({ overview }: { overview: Overview }) {
  const { period, metrics, customers } = overview;
  return (
    <>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs text-text-muted">
        <div className="ml-auto text-text-muted">Compared with {comparisonLabel(period.key)}</div>
      </div>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Card label="Net product revenue" metric={metrics.netProductRevenueKobo} />
        <Card label="Paid orders" metric={metrics.paidOrders} />
        <Card
          label="Purchasing customers"
          metric={customers.state === "available" ? customers.purchasingCustomers : undefined}
        />
        <Card label="Gross average order value" metric={metrics.grossAverageOrderValueKobo} />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-text-muted [overflow-wrap:anywhere] [&_b]:ml-1 [&_b]:text-text">
        <span>
          Gross product sales <b>{value(metrics.grossSalesKobo.value)}</b>
        </span>
        <span>
          Confirmed refunds <b>{value(metrics.confirmedRefundsKobo.value)}</b>
        </span>
        {customers.state === "available" && (
          <>
            <span>
              First-time <b>{customers.firstTimeCustomers.value}</b>
            </span>
            <span>
              Returning <b>{customers.returningCustomers.value}</b>
            </span>
            <span>
              Unlinked paid orders <b>{customers.unlinkedPaidOrders.value}</b>
            </span>
          </>
        )}
      </div>
    </>
  );
}

export function Operations({ counts: c }: { counts: Overview["operations"] }) {
  return (
    <section className={panel}>
      <Heading title="Current orders">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-xs text-text-muted">As of {lagos(c.asOf)}</span>
          <nav aria-label="Order shortcuts" className="flex items-center gap-2">
            <Link aria-label="Orders" title="Orders" href="/orders" className="inline-flex size-10 items-center justify-center rounded-md text-text-muted hover:bg-surface-sunken hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text">
              <ShoppingBag aria-hidden="true" size={18} />
            </Link>
            <Link aria-label="Refunds" title="Refunds" href="/refunds" className="inline-flex size-10 items-center justify-center rounded-md text-text-muted hover:bg-surface-sunken hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text">
              <RotateCcw aria-hidden="true" size={18} />
            </Link>
            <Link aria-label="Fulfilment" title="Fulfilment" href="/fulfilment" className="inline-flex size-10 items-center justify-center rounded-md text-text-muted hover:bg-surface-sunken hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text">
              <Truck aria-hidden="true" size={18} />
            </Link>
          </nav>
        </div>
      </Heading>
      <div className="mb-4">
        <h3 className="mb-2 text-small font-semibold text-text-muted">In progress</h3>
        <dl className="m-0 grid grid-cols-2 gap-4 md:grid-cols-3">
          {(
            [
              ["Awaiting processing", c.unfulfilled],
              ["Processing", c.processing],
              ["Dispatched", c.dispatched],
            ] as const
          ).map(([label, count]) => (
            <div className="text-text-muted" key={label}>
              <dt>{label}</dt>
              <dd className="m-0 text-xl font-semibold text-text">{count}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="border-t border-border pt-3">
        <h3 className="mb-2 text-small font-semibold text-text-muted">Payment attention</h3>
        <dl className="m-0 flex flex-wrap gap-x-5 gap-y-2">
          {Object.entries({
            "Payment review": c.paymentReviewOrders,
            "Pending payments": c.pendingPayments,
            "Failed payments": c.failedPayments,
            "Pending refunds": c.pendingRefunds,
          }).map(([label, count]) => (
            <div key={label} className="flex gap-2 text-text-muted">
              <dt>{label}</dt>
              <dd className="m-0 font-semibold text-text">{count}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="mt-3 border-t border-border pt-3">
        <h3 className="mb-2 text-xs font-medium text-text-muted">Order outcomes</h3>
        <dl className="m-0 flex flex-wrap gap-x-5 gap-y-2 text-xs text-text-muted">
          {Object.entries({
            Delivered: c.delivered,
            Returned: c.returned,
            Cancelled: c.cancelled,
          }).map(([label, count]) => (
            <div key={label} className="flex gap-2">
              <dt>{label}</dt>
              <dd className="m-0 font-semibold text-text">{count}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

export function Rankings({ query }: { query: string }) {
  const request = useAnalytics("products", query);
  if (!request.data) return <Pending name="best-selling products" request={request} />;
  return request.data.data.length ? (
    <ol className="m-0 list-decimal divide-y divide-border pl-5 marker:text-text-muted">
      {request.data.data.map((p) => (
        <li key={p.variantId} className="py-3 pl-1">
          <div className="flex flex-wrap justify-between gap-2 [overflow-wrap:anywhere]">
            <div>
              <b>{p.productName}</b>
              <div>
                {p.variantName} · {p.sku}
              </div>
            </div>
            <div className="sm:text-right">
              <b>{naira(p.grossSalesKobo)} gross</b>
              <div>{p.purchasedUnits} purchased</div>
            </div>
          </div>
        </li>
      ))}
    </ol>
  ) : (
    <p>No paid products in this period.</p>
  );
}

export function Stock() {
  const request = useAnalytics("inventory", "limit=5");
  const stock = request.data;
  return (
    <section className={panel}>
      <Heading title="Inventory alerts">
        <Link href="/products" className={link}>
          Manage stock
        </Link>
      </Heading>
      {!stock ? (
        <Pending name="inventory" request={request} />
      ) : (
        <>
          <div className="flex min-h-10 flex-wrap items-center gap-x-4 gap-y-2 text-text-muted">
            <b>Out of stock {stock.outOfStockCount}</b>
            <b>Low stock {stock.lowStockCount}</b>
            <span>Threshold {stock.lowStockThreshold}</span>
          </div>
          {stock.alerts.length ? (
            <ul className="m-0 list-none divide-y divide-border p-0">
              {stock.alerts.map((p) => (
                <li
                  key={p.variantId}
                  className="flex flex-wrap items-center justify-between gap-2 py-3 [overflow-wrap:anywhere]"
                >
                  <div>
                    <Link className={link} href={"/products/" + encodeURIComponent(p.productId)}>
                      {p.productName}
                    </Link>
                    <div>
                      {p.sku} · {p.size} · {p.color}
                    </div>
                  </div>
                  <div>
                    <Badge tone={p.state === "out_of_stock" ? "danger" : "warning"}>{statusLabel(p.state)}</Badge>{" "}
                    {p.available} available
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p>No current stock alerts.</p>
          )}
        </>
      )}
    </section>
  );
}

export function Table({ caption, headers, children }: { caption: string; headers: string[]; children: ReactNode }) {
  return (
    <div
      role="region"
      aria-label={caption}
      tabIndex={0}
      className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-text [&_th]:text-left [&_th]:font-semibold [&_tr]:border-b [&_tr]:border-border [&_td]:py-3 [&_th]:py-3 [&_td]:pr-5 [&_th]:pr-5 [&_td]:whitespace-nowrap"
    >
      <DataTable caption={caption}>
        <thead>
          <tr>
            {headers.map((h) => (
              <th scope="col" key={h}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </DataTable>
    </div>
  );
}
export function RecentOrders() {
  const request = useAnalytics("recent-orders", "limit=5");
  const orders = request.data?.data;
  return (
    <section className={panel}>
      <Heading title="Recent orders">
        <nav aria-label="Store shortcuts" className="flex items-center gap-1">
          <Link aria-label="Products" title="Products" href="/products" className="inline-flex size-10 items-center justify-center rounded-md text-text-muted hover:bg-surface-sunken hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text">
            <Package aria-hidden="true" size={18} />
          </Link>
          <Link aria-label="Categories" title="Categories" href="/categories" className="inline-flex size-10 items-center justify-center rounded-md text-text-muted hover:bg-surface-sunken hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text">
            <Tags aria-hidden="true" size={18} />
          </Link>
          <Link aria-label="All orders" title="All orders" href="/orders" className="inline-flex size-10 items-center justify-center rounded-md text-text-muted hover:bg-surface-sunken hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text">
            <ShoppingBag aria-hidden="true" size={18} />
          </Link>
        </nav>
      </Heading>
      {!orders ? (
        <Pending name="recent orders" request={request} />
      ) : !orders.length ? (
        <p>No orders yet.</p>
      ) : (
        <>
          <ul className="m-0 list-none divide-y divide-border p-0 md:hidden">
            {orders.map((o) => (
              <li className="space-y-2 py-3 [overflow-wrap:anywhere]" key={o.orderReference}>
                <div className="flex flex-wrap justify-between gap-2 font-semibold">
                  <Link className={link} href={"/orders/" + encodeURIComponent(o.orderReference)}>
                    {o.orderReference}
                  </Link>
                  <span>
                    <span className="sr-only">Product total </span>
                    {naira(o.productTotalKobo)}
                  </span>
                </div>
                <div className="flex flex-wrap justify-between gap-x-2 text-text-muted">
                  <span>{o.customerName}</span>
                  <span>{lagos(o.createdAt)}</span>
                </div>
                <div className="flex flex-wrap gap-4">
                  <span>
                    Payment <Badge tone={badgeTone(o.paymentStatus)}>{statusLabel(o.paymentStatus)}</Badge>
                  </span>
                  <span>
                    Fulfilment <Badge tone={badgeTone(o.fulfilmentStatus)}>{statusLabel(o.fulfilmentStatus)}</Badge>
                  </span>
                </div>
              </li>
            ))}
          </ul>
          <div className="hidden md:block">
            <Table
              caption="Latest orders across all dates"
              headers={["Order", "Customer", "Created", "Product total", "Payment", "Fulfilment"]}
            >
              {orders.map((o) => (
                <tr key={o.orderReference}>
                  <td>
                    <Link className={link} href={"/orders/" + encodeURIComponent(o.orderReference)}>
                      {o.orderReference}
                    </Link>
                  </td>
                  <td>{o.customerName}</td>
                  <td>{lagos(o.createdAt)}</td>
                  <td>{naira(o.productTotalKobo)}</td>
                  <td>
                    <Badge tone={badgeTone(o.paymentStatus)}>{statusLabel(o.paymentStatus)}</Badge>
                  </td>
                  <td>
                    <Badge tone={badgeTone(o.fulfilmentStatus)}>{statusLabel(o.fulfilmentStatus)}</Badge>
                  </td>
                </tr>
              ))}
            </Table>
          </div>
        </>
      )}
    </section>
  );
}
