import { cookies } from "next/headers";
import { loadGuestOrderFromAuthorization } from "../../../../lib/receipt/server";
import { receiptCookieTokenForReference } from "../../../../lib/checkout/session";

export const dynamic = "force-dynamic";

const PRIVATE_RESPONSE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
  Vary: "Authorization, Cookie",
};

type RouteContext = { params: Promise<{ reference: string }> };

/** Same-origin private receipt proxy. The token is read from a header or scoped HttpOnly cookie, never logged or returned. */
export async function GET(request: Request, { params }: RouteContext): Promise<Response> {
  const { reference } = await params;
  const jar = await cookies();
  const receiptToken = receiptCookieTokenForReference((name) => jar.get(name)?.value, reference);
  const result = await loadGuestOrderFromAuthorization(reference, request.headers.get("authorization"), undefined, receiptToken);
  return Response.json(result, { headers: PRIVATE_RESPONSE_HEADERS });
}
