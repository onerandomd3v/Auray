import { lagos, naira, useAnalytics, type Trends } from "./analytics";
import { Pending, Table, link } from "./sections";

function Chart({ buckets, revenue = false }: { buckets: Trends["buckets"]; revenue?: boolean }) {
  const title = revenue ? "Net product revenue" : "Paid orders";
  const format = (n: bigint) => (revenue ? naira(String(n)) : n.toLocaleString("en-NG"));
  const values = buckets.map((b) => BigInt(revenue ? b.netRevenueKobo : b.paidOrders));
  const min = values.reduce((a, b) => (a < b ? a : b), BigInt(0));
  const max = values.reduce((a, b) => (a > b ? a : b), BigInt(0));
  // Convert only the bounded drawing coordinate to a number.
  const y = (n: bigint) => (max === min ? 100 : Number(((max - n) * BigInt(10000)) / (max - min)) / 100);
  const zero = y(BigInt(0));
  return (
    <figure className="m-0 my-5">
      <figcaption className="mb-2 flex flex-wrap justify-between gap-2 [overflow-wrap:anywhere]">
        <b>{title}</b>
        <span>{min === max ? "All intervals at " + format(min) : format(min) + " to " + format(max)}</span>
      </figcaption>
      <div
        className="flex h-28 items-stretch gap-px border-y border-border bg-surface"
        role="img"
        aria-label={title + " by interval, exact values in the table below"}
      >
        {values.map((n, i) => {
          const bucket = buckets[i]!;
          const label = lagos(bucket.from) + " – " + lagos(bucket.to) + " · " + format(n);
          return (
            <div key={bucket.from} title={label} className="relative flex flex-1 justify-center">
              <span
                className={"absolute w-full max-w-10 " + (n < BigInt(0) ? "bg-danger" : "bg-action")}
                style={{ top: Math.min(zero, y(n)) + "%", height: Math.abs(zero - y(n)) + "%" }}
              />
              <span className="absolute w-full border-t border-text" style={{ top: zero + "%" }} />
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex flex-wrap justify-between gap-2 text-text-muted">
        <span>{lagos(buckets[0]!.from)}</span>
        <span>{lagos(buckets[buckets.length - 1]!.to)}</span>
      </div>
    </figure>
  );
}

export function SalesTrends({ query }: { query: string }) {
  const request = useAnalytics("trends", query);
  if (!request.data) return <Pending name="sales trends" request={request} />;
  const { buckets, grain } = request.data;
  if (!buckets.length) return <p>No trend data in this period.</p>;
  return (
    <>
      <div className="text-text-muted">By {grain} · Lagos time · Bars below zero show negative revenue.</div>
      <Chart buckets={buckets} revenue />
      <Chart buckets={buckets} />
      <details>
        <summary className={link + " cursor-pointer py-2"}>View exact figures</summary>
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
      </details>
    </>
  );
}
