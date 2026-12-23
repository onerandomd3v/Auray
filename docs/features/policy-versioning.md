# Policy versioning and checkout integration

## Bundle format and authority

The database is the only runtime source of policy wording. `policy_drafts` stores the private owner draft, `policy_versions` stores immutable published snapshots, and `active_policy` selects one version atomically. Public reads expose only the active published snapshot. No deployment, migration, startup hook or frontend component seeds policy wording.

New versions contain a JSON envelope in the existing `content` field with format `auray-policy-bundle/v1` and exactly five unique documents in canonical order: `terms-and-conditions`, `returns-and-refund`, `shipping-and-delivery`, `privacy`, and `cookies`. Each document keeps its exact Markdown text in its `content` value. The API validates the format, uniqueness and completeness before publication. The public API and checkout contract continue to carry the exact versioned `content` string.

Only a valid five-document bundle is an official policy version. A provisional single-document record is never rendered, returned as the current policy, accepted by checkout or eligible as the active version for publishing. Checkout returns an unavailable-policy error until the first official bundle is published. If provisional rows exist in a pre-launch database, complete the guarded cleanup below before publishing version 1.

## Owner publication procedure

The approved source files are [`docs/policies/terms-and-conditions.md`](../policies/terms-and-conditions.md), [`returns-and-refund.md`](../policies/returns-and-refund.md), [`shipping-and-delivery.md`](../policies/shipping-and-delivery.md), [`privacy.md`](../policies/privacy.md), and [`cookies.md`](../policies/cookies.md). Copy each complete file, including headings, tables and references, into its matching Admin → Policies document editor. Do not add effective dates or alter the approved terms. Inspect the full saved preview before publication.

For an empty database:

1. Verify the application and migration database URLs identify the intended environment, then apply the reviewed database migrations.
2. Bootstrap the owner account, complete MFA setup, and sign into the authenticated Admin application.
3. Open Policies. Complete all five document editors from the approved Markdown sources, save the draft and inspect every section in the saved preview.
4. Review the complete publication preview and explicitly confirm. The API creates version 1, switches the active pointer and records publication and activation audit events in one owner-authorized transaction. Checkout remains unavailable before this succeeds.
5. Read the public policy endpoint and five storefront routes. Confirm every document matches its source and the reported version is 1.

For a database that contains provisional policy records, publication is blocked until the data is proven safe to remove. Do not use Admin history as evidence that a single-document record is official. Do not remove any policy version referenced by an order or checkout attempt. After completing the preconditions below, use the explicit operator transaction to clear only reviewed, unreferenced provisional policy versions. The transaction requires an exact version-ID and content-hash allowlist, rejects bundle-shaped rows, and leaves the draft untouched. The next authenticated owner publication then creates official version 1 after the owner replaces the draft with a valid complete bundle.

### Guarded provisional-record cleanup

This procedure is for a pre-launch database that is confirmed to contain no customer purchases governed by a provisional policy. It is an operator-run data change and is never part of deployment, migrations, API startup or CI. Do not run it against production without the business owner's explicit authorization, a verified backup and a reviewed maintenance window. If any precondition is false or uncertain, stop and preserve the database for owner review.

1. Confirm the database identity and environment using the provider console and application/migration configuration. Take a database backup and verify that it can be restored to an isolated database.
2. Run read-only inspection queries. Inspect the complete content of every returned row. Record the exact version IDs and stored SHA-256 values that the owner confirms are provisional single-document Markdown. Any five-document bundle, unfamiliar content, mismatch, or uncertainty means stop and preserve the database.

```sql
select p.id, p.version_number, p.published_at, p.content_sha256, p.content,
       (a.policy_version_id = p.id) as is_active,
       (select count(*) from orders o where o.accepted_policy_version_id = p.id) as order_references,
       (select count(*) from checkout_attempts c where c.policy_version_id = p.id) as checkout_references
from policy_versions p
left join active_policy a on a.policy_version_id = p.id
order by p.version_number;

select count(*) as order_count from orders;
select count(*) as checkout_count from checkout_attempts;
select count(*) as policy_draft_count from policy_drafts;
```

3. If any order exists, any checkout attempt references a provisional version, or the returned rows do not match the expected provisional records, stop. Do not delete, rewrite, detach or reassign records. Escalate for owner review and a separately approved data-preservation plan.
4. When all checks are clear, run the following single transaction as the database owner. Replace the allowlist values with every exact ID and SHA-256 recorded during inspection. Do not use a wildcard, dynamically populate the allowlist from `policy_versions`, or include an unreviewed row. The transaction locks the relevant tables, verifies that the allowlist exactly matches all stored versions and hashes, rejects content that is not a single Markdown document, repeats the order and checkout-reference checks under lock, removes the active pointer only when it targets an allowlisted row, and deletes only those versions. It temporarily disables and restores only the append-only policy-version trigger. It leaves `policy_drafts` and all audit events unchanged. Any failed check aborts the transaction.

```sql
begin;
lock table active_policy, policy_versions, orders, checkout_attempts in share row exclusive mode;

create temporary table expected_provisional_policy_versions (
  id uuid primary key,
  content_sha256 text not null check (content_sha256 ~ '^[0-9a-f]{64}$')
) on commit drop;
-- Replace these placeholder rows with the exact IDs and hashes reviewed above.
insert into expected_provisional_policy_versions(id, content_sha256) values
  ('00000000-0000-4000-8000-000000000000', 'replace_with_64_character_reviewed_sha256');

do $$
declare
  expected_count integer;
  deleted_count integer;
begin
  select count(*) into expected_count from expected_provisional_policy_versions;
  if expected_count = 0 then
    raise exception 'provisional policy cleanup stopped: explicit reviewed version IDs are required';
  end if;
  if exists (
    select 1 from policy_versions p
    full join expected_provisional_policy_versions e on e.id = p.id
    where p.id is null or e.id is null or p.content_sha256 <> e.content_sha256
  ) then
    raise exception 'provisional policy cleanup stopped: stored versions or hashes do not exactly match the reviewed allowlist';
  end if;
  if exists (
    select 1 from policy_versions
    where content !~ '^[[:space:]]*#'
  ) then
    raise exception 'provisional policy cleanup stopped: a row is not confirmed single-document Markdown';
  end if;
  if exists (select 1 from orders) then
    raise exception 'provisional policy cleanup stopped: orders exist';
  end if;
  if exists (
    select 1 from policy_versions p
    join checkout_attempts c on c.policy_version_id = p.id
  ) then
    raise exception 'provisional policy cleanup stopped: a version is referenced by a checkout attempt';
  end if;
  if exists (
    select 1 from active_policy a
    where a.id <> 1 or not exists (
      select 1 from expected_provisional_policy_versions e where e.id = a.policy_version_id
    )
  ) then
    raise exception 'provisional policy cleanup stopped: active pointer does not target a reviewed provisional version';
  end if;
  delete from active_policy where id = 1;
  execute 'alter table policy_versions disable trigger policy_versions_append_only';
  delete from policy_versions p using expected_provisional_policy_versions e where p.id = e.id;
  get diagnostics deleted_count = row_count;
  if deleted_count <> expected_count then
    raise exception 'provisional policy cleanup stopped: deleted row count differs from the reviewed allowlist';
  end if;
  execute 'alter table policy_versions enable trigger policy_versions_append_only';
end $$;

commit;
```

5. Verify `policy_versions` and `active_policy` are empty and the append-only trigger is enabled. The draft and audit events remain unchanged. Keep the backup according to the organization's retention policy.
6. Bootstrap and authenticate the owner if needed. Replace every draft document with the five exact approved Markdown sources, save and inspect the full draft preview. Publication rejects any incomplete bundle. Then explicitly publish from Admin. Verify official version 1, the public API and five routes. Checkout must remain unavailable until that publication commits.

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

## Coordinated deployment and rollback

The five-document bundle changes the policy content contract consumed by Admin, Storefront and API. Deploy the API, Admin and Storefront as one coordinated release. Keep checkout unavailable or place the storefront in the approved maintenance state until all three components run compatible versions and the active policy has been verified as a complete bundle. The previous Storefront cannot reliably display the new bundle format, and the new Storefront deliberately fails closed if it receives a legacy single-document value. Do not expose a mixed-version release to checkout.

Rollback must preserve this contract. Never roll back only the API or Storefront across a policy publication or bundle-format change. If a rollback is required, disable checkout, roll back the coordinated application release, and restore a compatible active policy state only through a separately reviewed and authorized recovery procedure. Do not rewrite or delete immutable policy versions or order snapshots as part of application rollback. Resume checkout only after the deployed API returns a complete bundle that the deployed Storefront validates and displays. Database migrations and policy publication remain separate owner/operator actions and are not automatically reversed by application rollback.
