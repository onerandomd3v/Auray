import { useEffect, useState } from "react";
import { TableProperties, X } from "lucide-react";
import { Dialog } from "../components/dialog";
import { FilterSelect } from "../components/filter-select";
import { InfoTip } from "./info-tip";
import { lagos, naira, useAnalytics, type Trends } from "./analytics";
import { Pending, Table, panel } from "./sections";

function Chart({ buckets, revenue = false }: { buckets: Trends["buckets"]; revenue?: boolean }) {
  const title = revenue ? "Net product revenue" : "Orders paid";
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
        aria-label={title + " by interval, exact values in the figures dialog"}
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

export function SalesTrends({
  query,
  grain,
  onGrainChange,
  periodDays,
}: {
  query: string;
  grain: string;
  onGrainChange: (grain: string) => void;
  periodDays: number;
}) {
  const request = useAnalytics("trends", query);
  const [showFigures, setShowFigures] = useState(false);
  useEffect(() => setShowFigures(false), [query]);
  const buckets = request.data?.buckets;
  const controls = (
    <div className="mb-2 flex flex-wrap items-center gap-2">
      <h2 className="m-0 flex items-center gap-1 text-base font-semibold">
        Sales trends <InfoTip label="Sales trends">Charts show net product revenue and orders paid. Automatic chooses a suitable interval.</InfoTip>
      </h2>
      <div className="ml-auto flex items-center gap-2">
        <button
          type="button"
          aria-label="View exact figures"
          disabled={!buckets?.length}
          onClick={() => setShowFigures(true)}
          className="inline-flex size-10 items-center justify-center rounded-lg text-text hover:bg-surface-sunken focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text disabled:cursor-not-allowed disabled:opacity-50"
        >
          <TableProperties aria-hidden="true" size={17} />
        </button>
        <FilterSelect
          id="trend-grain"
          label="Trend interval"
          labelClassName="sr-only"
          triggerClassName="!w-auto !min-h-10 !justify-end !gap-2 !border-0 !bg-transparent !px-1 !py-1 rounded-none text-small hover:!border-transparent focus-visible:!border-transparent focus-visible:!outline-2 focus-visible:!outline-offset-2 focus-visible:!outline-text focus-visible:!shadow-none"
          value={grain}
          onChange={onGrainChange}
          options={[
            { value: "", label: "Automatic" },
            { value: "day", label: "Daily" },
            { value: "week", label: "Weekly" },
            { value: "month", label: "Monthly" },
          ]
            .filter((option) => option.value !== "day" || periodDays <= 62)
            .filter((option) => option.value !== "week" || periodDays <= 180)}
        />
      </div>
    </div>
  );
  if (!request.data)
    return (
      <>
        {controls}
        <Pending name="sales trends" request={request} />
      </>
    );
  if (!buckets?.length)
    return (
      <>
        {controls}
        <p>No trend data in this period.</p>
      </>
    );
  return (
    <>
      {controls}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Chart buckets={buckets} revenue />
        <Chart buckets={buckets} />
      </div>
      <Dialog
        open={showFigures}
        labelledBy="trend-figures-title"
        onCancel={() => setShowFigures(false)}
        className="sm:max-h-[min(85vh,48rem)] sm:w-[min(58rem,calc(100vw-3rem))]"
      >
        <div className="mb-5 flex items-start justify-between gap-4">
          <div>
            <h2 id="trend-figures-title" className="m-0 text-lg font-semibold">
              Sales trend figures
            </h2>
          </div>
          <button
            type="button"
            aria-label="Close sales trend figures"
            onClick={() => setShowFigures(false)}
            className="inline-flex size-11 shrink-0 items-center justify-center text-text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text"
          >
            <X aria-hidden="true" size={18} />
          </button>
        </div>
        <Table
          caption="Sales trend figures"
          headers={["From", "Until (exclusive)", "Net product revenue", "Orders paid"]}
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
      </Dialog>
    </>
  );
}
