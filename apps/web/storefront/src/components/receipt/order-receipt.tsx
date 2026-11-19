import type { GuestOrder } from "../../lib/api/types";
import { formatOrderDate, isPaid } from "../../lib/receipt/document";
import { Price } from "../ui/price";
import { StatusBadge } from "../ui/badge";

/**
 * The receipt or order status, built only from the API's immutable order snapshot. The four status fields
 * stay separate: product payment, fulfilment and the delivery fee never imply one another.
 */
export function OrderReceipt({ order }: { order: GuestOrder }) {
  const paid = isPaid(order);
  return (
    <article aria-labelledby="receipt-title" className="flex flex-col gap-10">
      <header className="flex flex-col gap-3">
        <p className="index text-text-muted">{paid ? "Receipt" : "Order status"}</p>
        <h1 id="receipt-title" className="font-display text-display-sm text-text sm:text-display-md md:text-display-lg">
          Order {order.orderReference}
        </h1>
        <p className="text-small text-text-muted">
          Placed <time dateTime={order.createdAt}>{formatOrderDate(order.createdAt)}</time> (Lagos time)
        </p>
      </header>

      <section aria-labelledby="status-title" className="flex flex-col gap-4">
        <h2 id="status-title" className="sr-only">
          Status
        </h2>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-5 lg:grid-cols-4">
          {(
            [
              ["Order", <StatusBadge key="o" kind="order" value={order.orderStatus} />],
              ["Product payment", <StatusBadge key="p" kind="payment" value={order.productPayment.status} />],
              ["Fulfilment", <StatusBadge key="f" kind="fulfilment" value={order.fulfilmentStatus} />],
              [
                "Delivery fee",
                order.deliveryPayment ? (
                  <StatusBadge key="d" kind="deliveryPayment" value={order.deliveryPayment.status} />
                ) : (
                  <span key="d" className="text-small text-text-muted">
                    Not quoted yet
                  </span>
                ),
              ],
            ] as const
          ).map(([label, value]) => (
            <div key={label} className="flex flex-col gap-2 border-t border-border pt-4">
              <dt className="text-caption text-text-muted">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="items-title" className="flex flex-col gap-4">
        <h2 id="items-title" className="font-display text-title text-text">
          Items
        </h2>
        <table className="w-full text-small">
          <thead className="sr-only sm:not-sr-only">
            <tr className="border-b border-border text-left text-caption text-text-muted">
              <th scope="col" className="py-3 font-normal">
                Item
              </th>
              <th scope="col" className="py-3 text-right font-normal">
                Qty
              </th>
              <th scope="col" className="hidden py-3 text-right font-normal sm:table-cell">
                Price
              </th>
              <th scope="col" className="py-3 text-right font-normal">
                Total
              </th>
            </tr>
          </thead>
          <tbody>
            {order.items.map((item) => (
              <tr key={item.sku} className="border-b border-border align-top">
                <td className="py-4 pr-4">
                  <span className="block text-text">{item.productName}</span>
                  <span className="block text-caption text-text-muted">
                    {item.color} · Size {item.size}
                  </span>
                  <span className="block text-caption text-text-muted">{item.sku}</span>
                </td>
                <td className="py-4 text-right tabular-nums text-text">{item.quantity}</td>
                <td className="hidden py-4 text-right text-text-muted sm:table-cell">
                  <Price amountKobo={item.unitPrice.amountKobo} />
                </td>
                <td className="py-4 text-right text-text">
                  <Price amountKobo={item.lineTotal.amountKobo} />
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" colSpan={2} className="pt-5 text-left font-normal text-text sm:hidden">
                Product total{paid ? " paid" : ""}
              </th>
              <th scope="row" colSpan={3} className="hidden pt-5 text-left font-normal text-text sm:table-cell">
                Product total{paid ? " paid" : ""}
              </th>
              <td className="pt-5 text-right text-body-lg text-text">
                <Price amountKobo={order.productTotal.amountKobo} />
              </td>
            </tr>
          </tfoot>
        </table>
        <p className="text-caption text-text-muted">This total covers the products only. Delivery is quoted and paid separately outside this website.</p>
      </section>
    </article>
  );
}
