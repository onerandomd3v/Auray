import type { GuestOrder, StoreInfo } from "../api/types";
import { deliveryPaymentStatus, fulfilmentStatus, orderStatus, paymentStatus } from "../../components/ui/status";
import { formatNaira } from "../../components/ui/price";

/** "18 November 2026, 3:04 pm", in Lagos time so every copy of the receipt agrees. */
export function formatOrderDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-NG", { day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Africa/Lagos" }).format(date);
}

export const isPaid = (order: Pick<GuestOrder, "productPayment">) => order.productPayment.status === "succeeded";

/** "Auray-receipt-AUR-1001.html" once paid, otherwise "Auray-order-AUR-1001.html". */
export function receiptFilename(order: Pick<GuestOrder, "orderReference" | "productPayment">): string {
  return `Auray-${isPaid(order) ? "receipt" : "order"}-${order.orderReference.replace(/[^A-Za-z0-9-]/g, "")}.html`;
}

const escape = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * A self-contained HTML copy of the receipt for "Download": no scripts, no external requests, no token and
 * no personal details (the private order view has none). Built only from the API's immutable order snapshot.
 */
export function receiptHtml(order: GuestOrder, store: Pick<StoreInfo, "storeName" | "supportEmail"> | null): string {
  const paid = isPaid(order);
  const title = `${paid ? "Receipt" : "Order status"} ${order.orderReference}`;
  const rows = order.items
    .map(
      (i) =>
        `<tr><td>${escape(i.productName)}<br><small>${escape(i.color)} · Size ${escape(i.size)} · ${escape(i.sku)}</small></td><td class="n">${i.quantity}</td><td class="n">${formatNaira(i.unitPrice.amountKobo)}</td><td class="n">${formatNaira(i.lineTotal.amountKobo)}</td></tr>`,
    )
    .join("");
  const status = (label: string, value: string) => `<tr><th scope="row">${label}</th><td>${escape(value)}</td></tr>`;
  const delivery = order.deliveryPayment ? deliveryPaymentStatus[order.deliveryPayment.status].label : "Not quoted yet";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${escape(title)}</title>
<style>body{font:14px/1.6 system-ui,sans-serif;color:#660033;background:#fff;max-width:720px;margin:40px auto;padding:0 20px}h1{font-weight:400;font-size:28px;margin:0 0 4px}table{width:100%;border-collapse:collapse;margin:24px 0}td,th{border-bottom:1px solid #e2ddb8;padding:8px 4px;text-align:left;vertical-align:top}.n{text-align:right;white-space:nowrap}small{color:#75465b}p{color:#75465b}</style></head>
<body><p>${escape(store?.storeName ?? "Auray")}</p><h1>${escape(title)}</h1><p>Placed ${escape(formatOrderDate(order.createdAt))} (Lagos time)</p>
<table>${status("Order", orderStatus[order.orderStatus].label)}${status("Product payment", paymentStatus[order.productPayment.status].label)}${status("Fulfilment", fulfilmentStatus[order.fulfilmentStatus].label)}${status("Delivery fee", delivery)}</table>
<table><thead><tr><th>Item</th><th class="n">Qty</th><th class="n">Price</th><th class="n">Total</th></tr></thead><tbody>${rows}</tbody>
<tfoot><tr><th colspan="3">Product total${paid ? " paid" : ""}</th><td class="n"><strong>${formatNaira(order.productTotal.amountKobo)}</strong></td></tr></tfoot></table>
<p>This total covers the products only. Delivery is quoted and paid separately outside the website.</p>
${store?.supportEmail ? `<p>Questions: ${escape(store.supportEmail)}</p>` : ""}
</body></html>`;
}
