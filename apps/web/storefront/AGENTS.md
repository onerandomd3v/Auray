# Storefront agent instructions

Inherit root `AGENTS.md`. This is the **public** Next.js application, deployed independently of the owner admin.
- Public browsing, categories, variants, cart, guest checkout, **public currently published Business Policies page**, policy acceptance and private read-only order confirmation belong here. Fixed same-origin customer-authentication BFF routes exist behind default-off gates. The customer order portal UI, order ownership, customer order reads and refund application are not implemented; refund requests are handled over official support channels.
- Never implement authoritative prices, stock decrements, payment verification, privileged auth or direct DB access in this app.
- Always request server-calculated checkout totals; do not expose guest order details using only an order number. Require acceptance of the active immutable policy version when placing an order; show updated terms and seek fresh acceptance if the version changes before submission.
- Use accessible responsive Next.js patterns; follow root `BRAND.md` and the `@auray/brand` tokens/assets; do not invent other branding.
- Treat private guest token URLs as secrets: no analytics/referrer exposure, `no-store`, careful logging.
- Add tests for changes and run the app's real lint/typecheck/test/build commands when available; describe exactly what each automated check covers and what still needs integration or deployment evidence.

- Use Tailwind CSS v4 utilities for application styling; keep only the necessary global CSS and import brand tokens from `@auray/brand/tokens.css`. Do not introduce CSS frameworks or component libraries without approval.
