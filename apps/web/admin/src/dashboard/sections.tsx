import Link from "next/link";
import type { ReactNode } from "react";
import { useId, useState } from "react";
import { Package, RotateCcw, ShoppingBag, Tags, Truck, X } from "lucide-react";
import { Badge, Feedback, LoadingState } from "../components/feedback";
import { Button } from "../components/button";
import { DataTable } from "../components/data-table";
import { Dialog } from "../components/dialog";
import { badgeTone, statusLabel } from "../orders/presentation";
import { InfoTip } from "./info-tip";
import { lagos, lagosDate, naira, useAnalytics, type Overview, type Metric } from "./analytics";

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
function Card({ label, metric, help, details, reporting }: {
  label: string;
  metric?: Metric;
  help: ReactNode;
  details?: ReactNode;
  reporting: Pick<Overview, "period" | "comparison">;
}) {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const unchanged = metric?.previous !== null && metric?.previous === metric?.value;
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-white p-3 [overflow-wrap:anywhere] sm:p-4">
      <span className="flex items-center gap-1 text-text-muted max-sm:min-h-[2lh]">
        {label} <InfoTip label={label}>{help}</InfoTip>
      </span>
      {details ? (
        <button
          type="button"
          aria-label={`View ${label} details`}
          onClick={() => setOpen(true)}
          className="flex min-h-20 w-full flex-1 flex-col items-start text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text"
        >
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
                    metric.changePercent < 0
                      ? "text-danger"
                      : metric.changePercent > 0
                        ? "text-success"
                        : "text-text-muted"
                  }
                >
                  {metric.changePercent.toLocaleString("en-NG", {
                    signDisplay: "exceptZero",
                    maximumFractionDigits: 2,
                  })}%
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
            <span className="mt-auto text-xs text-text-muted">Customer reads disabled</span>
          )}
        </button>
      ) : (
        <>
          <strong className="text-lg font-semibold leading-tight tabular-nums sm:text-2xl">
            {metric ? value(metric.value) : "Unavailable"}
          </strong>
          {metric ? (
            <div className="mt-auto flex flex-wrap items-baseline gap-x-2 text-xs text-text-muted max-sm:flex-col">
              {unchanged
                ? "No change"
                : metric.changePercent !== null
                  ? `${metric.changePercent.toLocaleString("en-NG", { signDisplay: "exceptZero", maximumFractionDigits: 2 })}%`
                  : metric.changeReason === "no_eligible_orders"
                    ? "No paid orders"
                    : metric.previous === null
                      ? "No previous value"
                      : metric.changeReason === "zero_baseline"
                        ? "Zero baseline"
                        : "No comparison"}
              {!unchanged && metric.previous !== null && <div>Previous {value(metric.previous)}</div>}
            </div>
          ) : (
            <span>Customer reads disabled</span>
          )}
        </>
      )}
      {details && (
        <Dialog open={open} labelledBy={titleId} onCancel={() => setOpen(false)}>
          <div className="flex items-start justify-between gap-4">
            <h2 id={titleId} className="m-0 font-display text-title font-normal">
              {label}
            </h2>
            <button
              type="button"
              aria-label={`Close ${label} details`}
              onClick={() => setOpen(false)}
              className="inline-flex size-11 items-center justify-center text-text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text"
            >
              <X aria-hidden="true" size={18} />
            </button>
          </div>
          <div className="mt-5">{details}</div>
          <p className="mt-4 mb-0 border-t border-border pt-3 text-xs text-text-muted">
            {reporting.period.complete ? "Complete report" : "Report in progress"}. Reporting window {lagos(reporting.period.from)} – {lagos(reporting.period.to)} (end exclusive).
            <br />
            Compared with {lagos(reporting.comparison.from)} – {lagos(reporting.comparison.to)}.
          </p>
        </Dialog>
      )}
    </div>
  );
}

export function Summary({ overview }: { overview: Overview }) {
  const { metrics, customers } = overview;
  const reporting = { period: overview.period, comparison: overview.comparison };
  return (
    <>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Card
          label="Net product revenue"
          metric={metrics.netProductRevenueKobo}
          reporting={reporting}
          help="Gross product sales − confirmed refunds."
          details={
            <>
              <p className="m-0 mb-3">Gross product sales − confirmed refunds.</p>
              <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-4 gap-y-2">
                <dt>Gross product sales</dt>
                <dd className="m-0 font-semibold tabular-nums">{value(metrics.grossSalesKobo.value)}</dd>
                <dt>Confirmed refunds</dt>
                <dd className="m-0 font-semibold tabular-nums">{value(metrics.confirmedRefundsKobo.value)}</dd>
                <dt className="border-t border-border pt-2 font-semibold">Net product revenue</dt>
                <dd className="m-0 border-t border-border pt-2 font-semibold tabular-nums">
                  {value(metrics.netProductRevenueKobo.value)}
                </dd>
              </dl>
            </>
          }
        />
        <Card
          label="Orders paid"
          metric={metrics.paidOrders}
          reporting={reporting}
          help="Orders with a confirmed payment."
          details={
            <>
              <p className="m-0 mb-3">Orders with a confirmed payment.</p>
              {customers.state === "available" && (
                <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 border-t border-border pt-3">
                  <dt>
                    Unlinked orders
                    <span className="mt-1 block text-xs font-normal text-text-muted">
                      Paid orders without a customer profile.
                    </span>
                  </dt>
                  <dd className="m-0 font-semibold tabular-nums">{customers.unlinkedPaidOrders.value}</dd>
                </dl>
              )}
            </>
          }
        />
        <Card
          label="Purchasing customers"
          metric={customers.state === "available" ? customers.purchasingCustomers : undefined}
          reporting={reporting}
          help="Distinct customer profiles linked to paid orders."
          details={
            customers.state === "available" ? (
              <>
                <p className="m-0 mb-3">Distinct customer profiles linked to paid orders.</p>
                <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-4 gap-y-3 border-t border-border pt-3">
                  <div>
                    <dt>First-time</dt>
                    <dd className="mt-1 mb-0 text-xs text-text-muted">First paid order.</dd>
                  </div>
                  <dd className="m-0 font-semibold tabular-nums">{customers.firstTimeCustomers.value}</dd>
                  <div>
                    <dt>Returning</dt>
                    <dd className="mt-1 mb-0 text-xs text-text-muted">Has a paid order in this and an earlier period.</dd>
                  </div>
                  <dd className="m-0 font-semibold tabular-nums">{customers.returningCustomers.value}</dd>
                </dl>
              </>
            ) : (
              <p className="m-0">Customer analytics are unavailable right now.</p>
            )
          }
        />
        <Card
          label="Gross average order value"
          metric={metrics.grossAverageOrderValueKobo}
          reporting={reporting}
          help={<p className="m-0">Average product sales per paid order before refunds.</p>}
          details={
            <>
              <p className="m-0 mb-3">Gross average order value is gross product sales divided by orders paid.</p>
              <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-4 gap-y-2">
                <dt>Gross product sales</dt>
                <dd className="m-0 font-semibold tabular-nums">{value(metrics.grossSalesKobo.value)}</dd>
                <dt>Orders paid</dt>
                <dd className="m-0 font-semibold tabular-nums">{value(metrics.paidOrders.value)}</dd>
                <dt className="border-t border-border pt-2 font-semibold">Gross average order value</dt>
                <dd className="m-0 border-t border-border pt-2 font-semibold tabular-nums">
                  {value(metrics.grossAverageOrderValueKobo.value)}
                </dd>
              </dl>
            </>
          }
        />
      </div>
    </>
  );
}

export function Operations({ counts: c }: { counts: Overview["operations"] }) {
  return (
    <section className={panel}>
      <div className="mb-3 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="m-0 flex items-center gap-1 text-base font-semibold">
            Current orders <InfoTip label="Current orders">Live order, payment, refund, and fulfilment counts. These counts do not change with the selected reporting dates.</InfoTip>
          </h2>
          <p className="mt-1 mb-0 text-xs text-text-muted">{lagosDate(c.asOf)}</p>
        </div>
        <nav aria-label="Order shortcuts" className="flex shrink-0 items-center gap-2">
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
      <div className="mb-4">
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
          <div className="flex gap-2 text-text-muted">
            <dt>Payment review <InfoTip label="Payment review">Orders with a disputed, underpaid, or held payment that needs review.</InfoTip></dt>
            <dd className="m-0 font-semibold text-text">{c.paymentReviewOrders}</dd>
          </div>
          <div className="flex gap-2 text-text-muted">
            <dt>Pending payments <InfoTip label="Pending payments">Orders whose payment has not yet been confirmed.</InfoTip></dt>
            <dd className="m-0 font-semibold text-text">{c.pendingPayments}</dd>
          </div>
          <div className="flex gap-2 text-text-muted">
            <dt>Failed payments <InfoTip label="Failed payments">Payment attempts that did not complete successfully.</InfoTip></dt>
            <dd className="m-0 font-semibold text-text">{c.failedPayments}</dd>
          </div>
          <div className="flex gap-2 text-text-muted">
            <dt>Pending refunds <InfoTip label="Pending refunds">Refunds requested but not yet confirmed as completed.</InfoTip></dt>
            <dd className="m-0 font-semibold text-text">{c.pendingRefunds}</dd>
          </div>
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
            <span className="inline-flex items-center gap-1">
              Threshold {stock.lowStockThreshold}
              <InfoTip label="Low-stock threshold">Variants with available stock at or below this number are flagged as low stock.</InfoTip>
            </span>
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
