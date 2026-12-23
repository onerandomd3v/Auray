# Storefront agent instructions

Inherit root `AGENTS.md`. This is the **public** Next.js application, deployed independently of the owner admin.
- Public browsing, categories, variants, cart, guest checkout, the **Legal and Policies directory and its five published document pages**, policy acceptance, private read-only order confirmation and the passwordless customer order portal belong here. Fixed same-origin customer BFF routes and portal UI use default-off gates. The portal displays only explicit customer order grants. Customer refund application is not implemented; refund requests are handled over official support channels.
- Never implement authoritative prices, stock decrements, payment verification, privileged auth or direct DB access in this app.
- Project customer refund status only from the customer API's authoritative financial evidence. Keep requested amounts distinct from provider-confirmed returns and identify provider dispatch timing as an estimate. Customer refund initiation remains unavailable.
- Always request server-calculated checkout totals; do not expose guest order details using only an order number. Require acceptance of the active immutable policy version when placing an order; show updated terms and seek fresh acceptance if the version changes before submission.
- Use accessible responsive Next.js patterns; follow root `BRAND.md` and the `@auray/brand` tokens/assets; do not invent other branding.
- Treat private guest token URLs as secrets: no analytics/referrer exposure, `no-store`, careful logging.
- Add tests for changes and run the app's real lint/typecheck/test/build commands when available; describe exactly what each automated check covers and what still needs integration or deployment evidence.

- Use Tailwind CSS v4 utilities for application styling; keep only the necessary global CSS and import brand tokens from `@auray/brand/tokens.css`. Do not introduce CSS frameworks or component libraries without approval.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
