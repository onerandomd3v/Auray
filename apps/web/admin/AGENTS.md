# Admin agent instructions

Inherit root `AGENTS.md`. This is a **separate**, independently deployable Next.js app for one Auray owner.
- Keep owner session cookies host-only; use server-side BFF where established and enforce authorisation again in NestJS.
- Never expose internal API credentials, R2 signing keys, password hashes or session tokens to the browser.
- Admin covers catalogue, variant stock, orders, fulfilment, policy draft/preview/publish, notifications, and **owner-initiated product refunds through secured NestJS/Bachs endpoints**. No direct SQL, direct provider secrets or manual modification of authoritative payment status.
- All privileged writes require CSRF/origin protection, explicit validation, suitable confirmations and audit logging.
- Do not make `Paid` a manually editable UI status or conflate delivery fee with product payment. Delivery quotes/payments are recorded manually, never collected through the site. Refund submission must require explicit confirmation, remain separate from original payment state, and display actual provider status.
- Follow approved brand assets; test login/session, destructive changes, product variants, policy publishing and accessibility.

- Use Tailwind CSS v4 utilities for application styling; keep only the necessary global CSS and import brand tokens from `@auray/brand/tokens.css` (see root `BRAND.md`). Do not introduce CSS frameworks or component libraries without approval.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
