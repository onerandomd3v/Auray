# Policy versioning and checkout integration

## Bundle format and authority

The database is the only runtime source of policy wording. `policy_drafts` stores the private owner draft, `policy_versions` stores immutable published snapshots, and `active_policy` selects one version atomically. Public reads expose only the active published snapshot. No deployment, migration, startup hook or frontend component seeds policy wording.

New versions contain a JSON envelope in the existing `content` field with format `auray-policy-bundle/v1` and exactly five unique documents in canonical order: `terms-and-conditions`, `returns-and-refund`, `shipping-and-delivery`, `privacy`, and `cookies`. Each document keeps its exact Markdown text in its `content` value. The API validates the format, uniqueness and completeness before publication. The public API and checkout contract continue to carry the exact versioned `content` string.

Historical versions whose `content` is a legacy single Markdown document remain readable in Admin history and continue to support existing order snapshots and checkout acceptance. They are not rewritten or reinterpreted as one of the new five documents. The storefront's five individual pages show a clear unpublished/legacy state until an owner publishes a complete bundle. The former `policy:activate-initial` command and `PolicyService.activateInitialPolicy` operation fail closed. The hash-pinned [`business-policy.md`](business-policy.md) remains unchanged as a historical source only.

## Owner publication procedure

The approved source files are [`docs/policies/terms-and-conditions.md`](../policies/terms-and-conditions.md), [`returns-and-refund.md`](../policies/returns-and-refund.md), [`shipping-and-delivery.md`](../policies/shipping-and-delivery.md), [`privacy.md`](../policies/privacy.md), and [`cookies.md`](../policies/cookies.md). Copy each complete file, including headings, tables and references, into its matching Admin → Policies document editor. Do not add effective dates or alter the approved terms. Inspect the full saved preview before publication.

For an empty database:

1. Verify the application and migration database URLs identify the intended environment, then apply the reviewed database migrations.
2. Bootstrap the owner account, complete MFA setup, and sign into the authenticated Admin application.
3. Open Policies. Complete all five document editors from the approved Markdown sources, save the draft and inspect every section in the saved preview.
4. Review the complete publication preview and explicitly confirm. The API creates version 1, switches the active pointer and records publication and activation audit events in one owner-authorized transaction. Checkout remains unavailable before this succeeds.
5. Read the public policy endpoint and five storefront routes. Confirm every document matches its source and the reported version is 1.

For a database with a currently active legacy or bundle version:

1. Do not run or restore the retired initial-activation command. It has no package-script entry and the service operation rejects the old source even when its pinned hash matches.
2. Confirm the current version and inspect history in Admin. Existing versions, source hashes, provenance events and order acceptance snapshots remain unchanged.
3. Save and review the full five-document bundle through Admin → Policies, then explicitly publish it against the version shown by the workspace. The new bundle becomes the next version. Existing orders retain the exact version and content they accepted.
4. Verify all five public routes and the public API return the new version. Begin a checkout using the previous version ID and confirm the API returns `409 POLICY_VERSION_STALE`. Reload the current policy and obtain fresh affirmative checkout acceptance.

These steps are for an authorized owner or operator. Never publish or activate policies from a migration or deployment job. Do not run production migrations or publish a production policy as part of code implementation or CI.

## Production contact configuration

Before the owner publishes the bundle in production, open Admin → Settings and configure the confirmed support email, support phone and business address in owner-managed store settings. The initial approved policy text contains the same confirmed contact details. Store settings drive the public contact components and footer. The configured phone is a telephone contact only. Set a WhatsApp URL only after the business has independently confirmed one. Verify the public values after saving. No production store settings are changed by this implementation.

## Checkout acceptance and immutable snapshots

For each new order, the API opens one PostgreSQL `READ COMMITTED` transaction, acquires the checkout-attempt mutex, and calls `PolicyService.validateCheckoutAcceptance(tx, input)` before inserting the order. It persists the returned `versionId`, exact `content`, and database `acceptedAt` values on the order in that same transaction. The transaction and policy row lock remain held through commit. An idempotent replay of an existing order returns its original acceptance snapshot without revalidating acceptance. No Bachs or other network request runs inside this transaction.

The service requires `policyAccepted === true` and a UUID `acceptedPolicyVersionId`. Missing/false acceptance and malformed IDs fail with 422. A non-current ID fails with 409 `POLICY_VERSION_STALE`, including the current version ID and number. If the active policy is absent, checkout fails closed with 503. The public `GET /v1/policies/current` route is unauthenticated and returns the existing `PolicyEnvelope`; it returns 404 before first publication.

The validation service locks only `active_policy(id = 1)` with `FOR SHARE`, then reads the immutable policy by the returned ID in a second statement. This runs inside the order transaction, and the lock remains held through commit. All policy writers use the transaction-scoped advisory lock before selecting or allocating a version, then lock or update the active pointer and append audit events in that transaction. If checkout locks first, publication waits until the order commits. If publication commits first, checkout sees the new pointer and rejects stale acceptance. Retry the whole order transaction after PostgreSQL serialization or deadlock errors.

## Owner draft and publication security

Authenticated owner routes provide draft editing, complete-bundle preview, publication and immutable history. The Admin UI edits one document at a time while saving the exact complete bundle to the existing draft row. An authorized publish verifies the saved draft revision, owner session and expected active version inside a transaction, creates the next immutable version, switches the active pointer and writes publication and activation audit events atomically. Drafts and history remain private. Public reads join only through the active pointer, so draft text is never returned.

The Admin BFF retains its fixed allowlist under `/v1/admin/policies`. Owner reads require the BFF transport key and a live session. Mutations additionally require the exact Admin Origin and browser CSRF header. A stale draft revision, stale active version or unchanged content returns 409 and cannot create a duplicate version. Published history remains immutable at the database level.

## Historical initial-source provenance

The former initial source remains at `docs/features/business-policy.md` exactly as recorded in history. Its source commit is `bb51f71413b67dd90f2331c98768c223bd05dd77`, its original audit source path is `docs/business-policy.md`, and its pinned UTF-8 SHA-256 is `8a49586dfced74433b143b398240b7cebde6bb8bb0bbeb158cee27d9e2e7966b`. The API regression test reads that preserved file, verifies the pinned digest through the retired activation guard, and confirms activation fails. Existing database audit records retain their original source path, commit and content hash. Do not update the file, constants, or historical events to the new bundle.
