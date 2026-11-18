# Auray Admin

Independent Next.js owner dashboard (port 3001). COD-393 adds product and category management screens over the existing NestJS catalogue contract.

## Routes

- `/` — catalogue dashboard entry point.
- `/products` — product list with search, category and status filters, cursor pagination, and supported status actions.
- `/products/new` — create a draft product.
- `/products/[id]` — edit product details and configure variants.
- `/categories` — list, create and edit categories, including sort order and parent category.

## Catalogue integration boundary

The backend routes are under `/v1/admin/catalog`: categories (`GET/POST/PUT`), products (`GET/POST/PUT` and `PATCH products/:id/status`), and product variants (`GET/POST/PUT`). Responses wrap records in `data`; product pages include `meta.nextCursor`. Variant `priceKobo` is an integer number in requests and a decimal string in responses.

The current API owner guard intentionally denies access until COD-385 provides verified authentication. Development therefore uses clearly labelled, in-memory sample fixtures. The mock is loaded only when `NODE_ENV=development`; production fails closed and does not expose sample catalogue data. Do not treat mock saves as persistent or as proof of live API integration.

Media upload is not available in the current API. Variant stock is displayed read-only; full stock management belongs to COD-394. No category, product or variant delete action is exposed.

## Design references

`BRAND.md`, `DESIGN.md`, and `@auray/brand` are the approved sources for the palette, typography, logo assets, tokens and interaction patterns. The admin imports the shared token CSS from its existing `globals.css` and uses the package wordmark and self-hosted Aileron and Poiret One fonts. Product photography is not displayed until a supported media workflow is available; the current API also does not return list price or inventory aggregates, so the list does not invent those values. Variant stock remains read-only here and full stock management is tracked separately.

All privileged live writes must remain behind server-side owner authorization and NestJS validation. See `AGENTS.md` and the repository security requirements.
