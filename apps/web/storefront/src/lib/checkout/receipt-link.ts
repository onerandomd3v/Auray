/**
 * The private receipt link: the read-only guest token travels only in the URL fragment, which browsers never
 * send to servers or in referrers. The receipt page (COD-402) reads it from `#t=…`, removes it from the
 * address bar, and sends it to the API only as a bearer header.
 */
export function receiptHref(orderReference: string, guestAccessToken: string): string {
  return `/receipt/${encodeURIComponent(orderReference)}#t=${encodeURIComponent(guestAccessToken)}`;
}
