/** The in-browser receipt path is token-free; its HttpOnly cookie authorizes the same-origin receipt proxy. */
export function receiptHref(orderReference: string): string {
  return `/receipt/${encodeURIComponent(orderReference)}`;
}
