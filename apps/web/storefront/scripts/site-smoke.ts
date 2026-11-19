/**
 * Production smoke check for a deployed storefront (read-only, no orders, no personal data).
 *
 *   STOREFRONT_URL=https://www.example.com pnpm --filter @auray/storefront smoke:site
 *   STOREFRONT_URL=http://localhost:3000 SMOKE_MODE=mock pnpm --filter @auray/storefront smoke:site
 *
 * Checks that public pages render, that private pages are never cached, indexed or referred, that unknown
 * pages return 404 and, in live mode, that the development stand-in for the Bachs page is unreachable.
 */
const base = process.env.STOREFRONT_URL?.replace(/\/+$/, "");
const mode = process.env.SMOKE_MODE === "mock" ? "mock" : "live";
if (!base) {
  console.error("Set STOREFRONT_URL, for example https://www.example.com");
  process.exit(2);
}

let failures = 0;
const check = (ok: boolean, label: string, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail ? `: ${detail}` : ""}`);
  if (!ok) failures++;
};

async function get(path: string) {
  const response = await fetch(`${base}${path}`, { redirect: "manual", headers: { "User-Agent": "auray-storefront-smoke" } });
  return { response, html: await response.text() };
}

async function main() {
  for (const path of ["/", "/shop", "/policies", "/support", "/cart"]) {
    const { response, html } = await get(path);
    check(response.status === 200, `public ${path}`, String(response.status));
    check(/<h1[\s>]/.test(html) || path === "/cart", `${path} has a page title`);
    check(!/Application error|Internal Server Error/i.test(html), `${path} renders without errors`);
  }

  for (const path of ["/checkout", "/checkout/return", "/receipt/AUR-SMOKE-0000"]) {
    const { response, html } = await get(path);
    const h = response.headers;
    check(response.status === 200, `private ${path}`, String(response.status));
    check(/no-store/.test(h.get("cache-control") ?? ""), `${path} Cache-Control no-store`, h.get("cache-control") ?? "missing");
    check(h.get("referrer-policy") === "no-referrer", `${path} Referrer-Policy no-referrer`, h.get("referrer-policy") ?? "missing");
    check(/noindex/.test(h.get("x-robots-tag") ?? ""), `${path} X-Robots-Tag noindex`, h.get("x-robots-tag") ?? "missing");
    check(!/[#?]t=[\x21-\x7E]{32,}/.test(html), `${path} contains no token`);
  }

  const missing = await get("/this-page-does-not-exist");
  check(missing.response.status === 404, "unknown page returns 404", String(missing.response.status));

  const stand = await get("/checkout/mock-payment");
  if (mode === "live") check(stand.response.status === 404, "mock payment page is unreachable in live mode", String(stand.response.status));
  else check(stand.response.status === 200, "mock payment page is available in mock mode", String(stand.response.status));

  console.log(failures ? `${failures} check(s) failed.` : "Storefront smoke check passed.");
  process.exit(failures ? 1 : 0);
}

void main().catch(() => {
  console.error(`FAIL could not reach ${base}`);
  process.exit(1);
});
