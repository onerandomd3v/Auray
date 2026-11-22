# Policy versioning and checkout integration

## Initial activation

For a new database, run migrations and then manually invoke `pnpm --filter @auray/api policy:activate-initial` against the intended database. This controlled setup command reads the exact pinned `docs/business-policy.md` source, normalizes Windows CRLF line endings to LF, and checks the pinned UTF-8 SHA-256 for the owner-approved source at commit `bb51f71413b67dd90f2331c98768c223bd05dd77`. Verify `DATABASE_URL` identifies the intended database before running it. The command requires its explicit confirmation flag, is safe to repeat, and does not run during API startup, migrations, or deployment. This is a manual first-run database setup step; checkout remains unavailable until the policy is active.

If an environment has no active policy, the authenticated owner can also open Admin → Policies, save the complete approved text as a draft, inspect the saved preview, and explicitly confirm publication. The API creates version 1, sets the active pointer and writes publication/activation audit events with the authenticated owner ID in one transaction. Later policy edits use this same owner workflow.

The operation publishes and activates version 1 in one transaction. Repeating it when the exact version 1 is active succeeds without creating a version or audit duplicate. Repeating it after a later version is active returns a no-op success and leaves the current pointer unchanged. A changed source or conflicting version 1 fails safely. The database records separate append-only publication and activation audit events with source path, source commit and content hash. No public or unauthenticated publishing endpoint is provided.

Policy drafts use the singleton `policy_drafts` table. Rows in `policy_versions` are immutable published versions; `active_policy` is the one-row authoritative pointer. Public reads join only through that pointer, so draft text is never returned.

## COD-395 checkout contract

On a new order path, COD-395 must open one PostgreSQL `READ COMMITTED` transaction, acquire the checkout-attempt mutex required by COD-390, and call `PolicyService.validateCheckoutAcceptance(tx, input)` before inserting the order. Persist the returned `versionId`, exact `content`, and database `acceptedAt` values on the order in that same transaction. Keep the transaction and its policy row lock through commit. Skip policy validation on an idempotent replay that returns an already-created order and its original acceptance snapshot. Do not hold this transaction open over Bachs or other network requests.

The service requires `policyAccepted === true` and a UUID `acceptedPolicyVersionId`. Missing/false acceptance and malformed IDs fail with 422. A non-current ID fails with 409 `POLICY_VERSION_STALE`, including the current version ID and number. If no active policy exists, checkout fails closed with 503. The public `GET /v1/policies/current` route is unauthenticated and returns the COD-383 `PolicyEnvelope`; it returns 404 if initial activation has not happened.

The validation service first locks only `active_policy(id = 1)` with `FOR SHARE`, then reads the immutable policy by the returned ID in a second statement. This must be called inside the order transaction and the lock must remain held through commit. All policy writers use the transaction-scoped advisory lock before selecting or allocating a version, then lock/update the active pointer and append audit events in that transaction. If checkout locks first, publication waits until the order commits. If publication commits first, checkout sees the new pointer and rejects stale acceptance. Retry the whole order transaction after PostgreSQL serialization/deadlock errors.

## COD-407 owner publication integration

COD-407 owns the authenticated backend draft, preview, publication and history lifecycle. COD-406 owns the admin screens and explicit owner confirmation UX. The authorized publish operation calls `PolicyService.publishVersionInTransaction(tx, content, authenticatedAdminId)` inside its transaction after confirming its draft and owner authorization. That method serializes publishers, creates the next immutable published version, switches the active pointer and writes publication/activation audit events atomically. Do not expose it through an unauthenticated route or call it from a deployment hook. Admin authentication and session rules remain owned by COD-385.

### Backend contract for COD-406

All paths below are under `/v1/admin/policies` and require the COD-385 BFF key plus a live owner session. Mutations additionally require the exact admin Origin and browser-supplied session CSRF header. The admin BFF must explicitly allowlist these fixed routes; it must never accept arbitrary API paths from the browser.

| Method and path | Request | Response |
| --- | --- | --- |
| `GET /current` | none | `{data: PublishedPolicy \| null}`; requires a live owner session |
| `GET /draft` | none | `{data: PolicyDraft \| null}` |
| `PUT /draft` | `{content, expectedRevision}` | `{data: PolicyDraft}`; use `null` only to create the first draft, then supply the last seen integer revision |
| `GET /draft/preview` | none | `{data: PolicyDraft}`; render saved text with escaped HTML and no executable Markdown/HTML |
| `POST /publish` | `{expectedRevision, expectedActiveVersionId, confirm: true}`; `expectedActiveVersionId` is `null` only when no policy is active | `{data: PublishedPolicy}` after one atomic publication |
| `GET /history?beforeVersion=N` | optional positive safe-integer cursor | `{data: PublishedPolicy[]}` newest first, at most 50 rows |
| `GET /history/:versionId` | published UUID | `{data: PublishedPolicy}` |

`PolicyDraft` has `content`, monotonic `revision`, `updatedAt` and `updatedBy`. `PublishedPolicy` has `versionId`, integer `version`, `publishedAt` and `content`. Drafts and history are private; the existing public `GET /v1/policies/current` reads only the published active pointer. A stale draft revision, stale active version, or unchanged content returns 409 and cannot create a duplicate version. After publication the draft revision advances, so a tab that still holds the old revision must reload. The admin must show the saved draft preview and explicit confirmation before calling publish. Published history is immutable at the database level. The server derives the publisher from the validated session and revalidates that session inside the publication transaction.

Draft content is limited to 100,000 JavaScript string units. `PUT /draft` accepts JSON bodies up to 640 KiB so escaped Unicode and control characters within that content limit can reach validation; other JSON routes keep Nest's default 100 KiB bound. The history cursor is a positive safe integer, and a cursor above the latest version simply returns the newest page.
