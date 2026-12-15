import Link from "next/link";
import type { ReactNode } from "react";
import { Badge, Feedback, LoadingState } from "../components/feedback";
import { Button } from "../components/button";
import { DataTable } from "../components/data-table";
import { badgeTone, statusLabel } from "../orders/presentation";
import { lagos, naira, useAnalytics, type Overview, type Metric } from "./analytics";

export const control =
  "min-h-11 min-w-0 max-w-full border border-border-strong bg-surface-raised px-3 text-small focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text";
export const panel = "min-w-0 border border-border bg-surface-raised p-4 sm:p-5";
export const link =
  "underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text";
export function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <h2 className="m-0 font-display text-2xl font-normal">{title}</h2>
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
function Card({ label, metric, primary = false }: { label: string; metric?: Metric; primary?: boolean }) {
  return (
    <div
      className={
        "flex flex-col gap-2 p-4 [overflow-wrap:anywhere] " +
        (primary ? "bg-surface-brand text-text-inverse" : "bg-surface-raised")
      }
    >
      <span>{label}</span>
      <strong className="text-xl tabular-nums xl:text-2xl">{metric ? value(metric.value) : "Unavailable"}</strong>
      {metric ? (
        <div className="mt-auto">
          {metric.changePercent !== null ? (
            <b>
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
          <div>Previous {value(metric.previous)}</div>
        </div>
      ) : (
        <span>Customer reads disabled</span>
      )}
    </div>
  );
}

export function Summary({ overview }: { overview: Overview }) {
  const { period, comparison, metrics, customers, asOf } = overview;
  return (
    <>
      <div className="mb-4 space-y-1">
        <div>
          <strong>
            {lagos(period.from)} – {lagos(period.to)}
          </strong>{" "}
          (end exclusive, Lagos){!period.complete && <> · In progress, observed through {lagos(asOf)}</>}
        </div>
        <div className="text-text-muted">
          Compared with {lagos(comparison.from)} – {lagos(comparison.to)}
        </div>
      </div>
      <div className="grid grid-cols-1 gap-px border border-border bg-border sm:grid-cols-2 xl:grid-cols-4">
        <Card label="Net product revenue" metric={metrics.netProductRevenueKobo} primary />
        <Card label="Paid orders" metric={metrics.paidOrders} />
        <Card
          label="Purchasing customers"
          metric={customers.state === "available" ? customers.purchasingCustomers : undefined}
        />
        <Card label="Gross average order value" metric={metrics.grossAverageOrderValueKobo} />
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-2 border-b border-border py-4 [overflow-wrap:anywhere]">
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
        <Link className={link} href="/fulfilment">
          Open fulfilment
        </Link>
      </Heading>
      <div className="mb-3 text-text-muted">As of {lagos(c.asOf)} Lagos · All dates</div>
      <dl className="m-0 grid grid-cols-2 gap-3">
        {(
          [
            ["Awaiting processing", c.unfulfilled],
            ["Processing", c.processing],
            ["Dispatched", c.dispatched],
            ["Payment review", c.paymentReviewOrders],
          ] as const
        ).map(([label, count]) => (
          <div className="bg-surface-sunken p-3" key={label}>
            <dt>{label}</dt>
            <dd className="m-0 text-xl font-bold">{count}</dd>
          </div>
        ))}
      </dl>
      <dl className="my-4 divide-y divide-border">
        {Object.entries({
          "Pending payments": c.pendingPayments,
          "Failed payments": c.failedPayments,
          "Pending refunds": c.pendingRefunds,
          Delivered: c.delivered,
          Returned: c.returned,
          Cancelled: c.cancelled,
        }).map(([label, count]) => (
          <div key={label} className="flex justify-between py-2">
            <dt>{label}</dt>
            <dd>{count}</dd>
          </div>
        ))}
      </dl>
      <div className="flex gap-5">
        <Link className={link} href="/orders">
          View orders
        </Link>
        <Link className={link} href="/refunds">
          Review refunds
        </Link>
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
          <div className="flex flex-wrap gap-x-4 gap-y-2">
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
        <Link href="/orders" className={link}>
          All orders
        </Link>
      </Heading>
      {!orders ? (
        <Pending name="recent orders" request={request} />
      ) : !orders.length ? (
        <p>No orders yet.</p>
      ) : (
        <Table
          caption="Latest orders across all dates"
          headers={["Order", "Customer", "Created (Lagos)", "Product total", "Payment", "Fulfilment"]}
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
      )}
    </section>
  );
}
