# Auray Admin

Independent Next.js owner dashboard (port 3001). COD-393 adds product and category management screens over the existing NestJS catalogue contract.

## Routes

- `/` — catalogue dashboard entry point.
- `/products` — product list with search, category and status filters, cursor pagination, and supported status actions.
- `/products/new` — create a draft product.
- `/products/[id]` — edit product details and configure variants.
- `/categories` — list, create and edit categories, including sort order and parent category.
- `/policies` — edit a revisioned business-policy draft, preview saved text safely, review active and historical published versions, and explicitly confirm publication.

## Catalogue integration boundary

The backend routes are under `/v1/admin/catalog`: categories (`GET/POST/PUT`), products (`GET/POST/PUT` and `PATCH products/:id/status`), and product variants (`GET/POST/PUT`). Responses wrap records in `data`; product pages include `meta.nextCursor`. Variant `priceKobo` is an integer number in requests and a decimal string in responses.

The authenticated, fixed-route Next.js BFF uses the COD-385 owner session and catalogue contracts. Browser code only calls same-origin `/api/admin/**` routes; API origins, the BFF transport key and client-identity HMAC key stay server-side. Sessions, MFA challenges and recovery grants use Secure, HttpOnly, host-only cookies. Mutations require the browser's exact Origin and the CSRF token from the readable host-only CSRF cookie in `X-CSRF-Token`. Production fails closed when configuration or an API integration is unavailable. Development may use clearly labelled in-memory fixtures; mock saves are not persistent.

Configure the server-only variables listed in `.env.example` through the deployment's secret manager. Keep the API private and reachable only from the BFF network; production BFF calls fail closed unless `ADMIN_API_PRIVATE_NETWORK_VERIFIED=true` is set after that network path is reviewed. Production sign-in also requires a reverse proxy to overwrite `x-auray-client-address` from the actual client connection and set `x-auray-client-address-signature` to the base64url HMAC-SHA256 of `auray-admin-proxy-address-v1\0<lowercase-address>` using `ADMIN_TRUSTED_PROXY_HMAC_KEY`. The BFF verifies the signature before deriving the separate rate-limit client ID; unsigned or mismatched requests fail closed. Never trust browser-supplied forwarding headers. This repository has no Caddyfile, proxy module/configuration or deployment network manifest, so header overwrite/signing and API privacy remain unverified release blockers. Do not set the verification flag or enable production owner login until the deployment configuration is reviewed and tested.

Product media uses the authenticated same-origin BFF and owner-authorized API routes. The API validates decoded JPEG, PNG and WebP content, stores originals through the provider-agnostic storage contract, and returns only configured public media URLs. Variant stock reads and writes use the verified variant contract, with stock-only payloads and authoritative `onHand`; inventory reservations remain owned by the API. No category, product or variant delete action is exposed.

The policy UI follows the COD-407 API contract for expected draft revisions, expected active-version IDs, explicit publication confirmation, immutable history and 50-version cursor pages. It uses the authenticated fixed-route BFF in production. The preview renders only a small Markdown subset as React text and elements; supplied HTML is never executed.

Order management has no verified admin API controller yet, so production order reads and corrections fail closed. Store/support settings remain unavailable until the COD-432 API contract is implemented. Do not add guessed routes; integrate those capabilities after their backend contracts are available.

## Design references

`BRAND.md`, `DESIGN.md`, and `@auray/brand` are the approved sources for the palette, typography, logo assets, tokens and interaction patterns. The admin imports the shared token CSS from its existing `globals.css` and uses the package wordmark and self-hosted Aileron and Poiret One fonts. Product photography is not displayed until a supported media workflow is available; the current API also does not return list price or inventory aggregates, so the list does not invent those values. Variant stock remains read-only here and full stock management is tracked separately.

All privileged live writes must remain behind server-side owner authorization and NestJS validation. See `AGENTS.md` and the repository security requirements.
