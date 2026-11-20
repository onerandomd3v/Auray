import { loadGuestOrderFromAuthorization } from "../../../../lib/receipt/server";

export const dynamic = "force-dynamic";

const PRIVATE_RESPONSE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
  Vary: "Authorization",
};

type RouteContext = { params: Promise<{ reference: string }> };

/** Same-origin private receipt proxy. The token is read from a header and is never logged or returned. */
export async function GET(request: Request, { params }: RouteContext): Promise<Response> {
  const { reference } = await params;
  const result = await loadGuestOrderFromAuthorization(reference, request.headers.get("authorization"));
  return Response.json(result, { headers: PRIVATE_RESPONSE_HEADERS });
}
