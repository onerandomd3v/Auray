import { getSubdivisions } from "@auray/geography/subdivisions";
import { countries, normalizeCountryCode } from "@auray/geography/countries";

export const dynamic = "force-static";

export function generateStaticParams() {
  return countries.map(({ code }) => ({ country: code }));
}

export async function GET(_request: Request, context: { params: Promise<{ country: string }> }) {
  const { country } = await context.params;
  const code = normalizeCountryCode(country);
  if (!code) return Response.json({ error: "Unknown country" }, { status: 404, headers: { "Cache-Control": "public, max-age=3600" } });
  const subdivisions = getSubdivisions(code);
  return Response.json({ subdivisions, hasSubdivisions: subdivisions.length > 0 }, { headers: { "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800" } });
}
