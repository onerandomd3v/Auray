import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { lagos, naira, useAnalytics, type Trends } from "./analytics";
import { Pending, Table, link, panel } from "./sections";

function Chart({ buckets, revenue = false }: { buckets: Trends["buckets"]; revenue?: boolean }) {
  const title = revenue ? "Net product revenue" : "Paid orders";
  const format = (n: bigint) => (revenue ? naira(String(n)) : n.toLocaleString("en-NG"));
  const values = buckets.map((b) => BigInt(revenue ? b.netRevenueKobo : b.paidOrders));
  const min = values.reduce((a, b) => (a < b ? a : b), BigInt(0));
  const max = values.reduce((a, b) => (a > b ? a : b), BigInt(0));
  // Convert only the bounded drawing coordinate to a number.
  const y = (n: bigint) => (max === min ? 100 : Number(((max - n) * BigInt(10000)) / (max - min)) / 100);
  const zero = y(BigInt(0));
  const points = values.map((n, i) => [((i + 0.5) * 100) / values.length, y(n)].join(",")).join(" ");
  return (
    <figure className={panel + " m-0"}>
      <figcaption className="mb-5 flex flex-wrap items-center justify-between gap-2 [overflow-wrap:anywhere]">
        <b className="text-base font-semibold">{title}</b>
        <span className="text-xs text-text-muted">
          {min === max ? "All intervals at " + format(min) : format(min) + " to " + format(max)}
        </span>
      </figcaption>
      <div
        className="relative flex h-40 items-stretch sm:h-44"
        role="img"
        aria-label={title + " by interval, exact values in the table below"}
      >
        <svg
          aria-hidden="true"
          className="absolute inset-0 h-full w-full overflow-visible"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
        >
          {[0, 25, 50, 75, 100].map((tick) => (
            <line
              key={tick}
              x1="0"
              x2="100"
              y1={tick}
              y2={tick}
              className="stroke-border"
              vectorEffect="non-scaling-stroke"
              strokeDasharray="4 4"
            />
          ))}
          <line x1="0" x2="100" y1={zero} y2={zero} vectorEffect="non-scaling-stroke" className="stroke-text-muted" />
          {revenue && values.length > 1 && (
            <>
              <polygon
                points={[50 / values.length + "," + zero, points, 100 - 50 / values.length + "," + zero].join(" ")}
                className="fill-action/10"
              />
              <polyline
                points={points}
                fill="none"
                className="stroke-action"
                strokeWidth="2.5"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            </>
          )}
        </svg>
        {values.map((n, i) => {
          const bucket = buckets[i]!;
          const label = lagos(bucket.from) + " – " + lagos(bucket.to) + " · " + format(n);
          return (
            <div key={bucket.from} title={label} className="group relative flex flex-1 justify-center">
              {revenue ? (
                <span
                  className={
                    "absolute size-2 -translate-y-1/2 rounded-full border border-white " +
                    (n < BigInt(0)
                      ? "bg-danger"
                      : values.length === 1
                        ? "bg-action"
                        : "bg-action opacity-0 group-hover:opacity-100")
                  }
                  style={{ top: y(n) + "%" }}
                />
              ) : (
                <span
                  className="absolute bottom-0 w-[70%] max-w-8 rounded-t-sm bg-action/80 group-hover:bg-action"
                  style={{ height: 100 - y(n) + "%" }}
                />
              )}
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex flex-wrap justify-between gap-2 text-xs text-text-muted">
        <span>{lagos(buckets[0]!.from)}</span>
        <span>{lagos(buckets[buckets.length - 1]!.to)}</span>
      </div>
    </figure>
  );
}

export function SalesTrends({ query }: { query: string }) {
  const request = useAnalytics("trends", query);
  const [showFigures, setShowFigures] = useState(false);
  if (!request.data) return <Pending name="sales trends" request={request} />;
  const { buckets, grain } = request.data;
  if (!buckets.length) return <p>No trend data in this period.</p>;
  return (
    <>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Chart buckets={buckets} revenue />
        <Chart buckets={buckets} />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-text-muted">
        <button
          type="button"
          aria-expanded={showFigures}
          aria-controls="trend-figures"
          onClick={() => setShowFigures((current) => !current)}
          className="inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-text hover:bg-surface-sunken focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text"
        >
          <span className={link}>{showFigures ? "Hide exact figures" : "View exact figures"}</span>
          <ChevronDown aria-hidden="true" size={16} className={showFigures ? "rotate-180" : ""} />
        </button>{" "}
        · By {grain} · Lagos time
      </div>
      {showFigures && (
        <div id="trend-figures" className="mt-2">
          <Table
            caption="Sales trends in Lagos time"
            headers={["From", "Until (exclusive)", "Net product revenue", "Paid orders"]}
          >
            {buckets.map((b) => (
              <tr key={b.from}>
                <td>{lagos(b.from)}</td>
                <td>{lagos(b.to)}</td>
                <td>{naira(b.netRevenueKobo)}</td>
                <td>{b.paidOrders}</td>
              </tr>
            ))}
          </Table>
        </div>
      )}
    </>
  );
}
