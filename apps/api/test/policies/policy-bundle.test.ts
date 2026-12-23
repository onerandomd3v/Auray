import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { ConflictException, ServiceUnavailableException, UnprocessableEntityException } from "@nestjs/common";
import { PolicyService, type PolicyTransaction } from "../../src/policies/policy.service.js";
import { parsePolicyBundle, POLICY_DOCUMENTS, serializePolicyBundle, validatePolicyBundle } from "../../src/policies/policy-bundle.js";

const root = new URL("../../../../", import.meta.url);

test("five approved source documents round-trip in a complete canonical bundle without text changes", async () => {
  const documents = await Promise.all(POLICY_DOCUMENTS.map(async ({ slug }) => ({
    slug,
    content: await readFile(new URL(`docs/policies/${slug}.md`, root), "utf8"),
  })));
  const serialized = serializePolicyBundle(documents);
  const parsed = parsePolicyBundle(serialized);
  assert.deepEqual(parsed?.documents, documents);
  assert.equal(validatePolicyBundle(serialized), true);
  for (const document of documents) assert.equal(parsed?.documents.find((entry) => entry.slug === document.slug)?.content, document.content);
});

test("policy bundles reject missing, duplicate, unknown, blank and malformed documents", () => {
  const complete = POLICY_DOCUMENTS.map(({ slug }) => ({ slug, content: `# ${slug}\n` }));
  const serialize = (documents: readonly { slug: string; content: string }[]) => JSON.stringify({ format: "auray-policy-bundle/v1", documents });
  assert.equal(validatePolicyBundle(serialize(complete.slice(0, 4))), false);
  assert.equal(validatePolicyBundle(serialize([...complete.slice(0, 4), complete[0]!])), false);
  assert.equal(validatePolicyBundle(serialize([...complete.slice(0, 4), { slug: "other", content: "# Other" }])), false);
  assert.equal(validatePolicyBundle(serialize([...complete.slice(0, 4), { ...complete[4]!, content: "  " }])), false);
  assert.equal(validatePolicyBundle("not json"), false);
  assert.equal(validatePolicyBundle("# Single document\n\nNot a complete collection."), false);
});

test("a provisional single-document active version is unavailable to public reads and checkout", async () => {
  const legacyRow = {
    versionId: "00000000-0000-4000-8000-000000000001",
    version: 1,
    publishedAt: new Date("2026-01-01T00:00:00Z"),
    content: "# Provisional single-document policy",
  };
  const database = { execute: async () => ({ rows: [legacyRow] }) };
  const service = new PolicyService(database as never);
  await assert.rejects(service.current(), (error: unknown) => error instanceof ServiceUnavailableException &&
    (error.getResponse() as { code?: string }).code === "OFFICIAL_POLICY_NOT_PUBLISHED");
  let call = 0;
  const tx = { execute: async () => ({ rows: ++call === 1 ? [{ policy_version_id: legacyRow.versionId }] : [legacyRow] }) } as unknown as PolicyTransaction;
  await assert.rejects(service.validateCheckoutAcceptance(tx, {
    acceptedPolicyVersionId: legacyRow.versionId,
    policyAccepted: true,
  }), (error: unknown) => error instanceof ServiceUnavailableException &&
    (error.getResponse() as { code?: string }).code === "OFFICIAL_POLICY_NOT_PUBLISHED");
});

test("a provisional single-document active version cannot be extended as an official version", async () => {
  const legacyId = "00000000-0000-4000-8000-000000000002";
  let call = 0;
  const tx = { execute: async () => ({ rows: ++call === 1 ? [] : [{ policy_version_id: legacyId, content: "# Provisional policy" }] }) } as unknown as PolicyTransaction;
  const content = serializePolicyBundle(POLICY_DOCUMENTS.map(({ slug }) => ({ slug, content: `# ${slug}` })));
  await assert.rejects(new PolicyService(undefined).publishVersionInTransaction(tx, content, 1), (error: unknown) =>
    error instanceof ConflictException && (error.getResponse() as { code?: string }).code === "PROVISIONAL_POLICY_DATABASE_CLEANUP_REQUIRED");
});

test("draft publication rejects an incomplete bundle before either initial or subsequent publication", async () => {
  const actor = { adminId: 1, email: "owner@example.invalid", sessionId: "session", csrfTokenHash: "hash" };
  for (const expectedActiveVersionId of [null, "00000000-0000-4000-8000-000000000003"]) {
    let calls = 0;
    const tx = { execute: async () => {
      calls += 1;
      if (calls === 2) return { rows: [{ credential_version: 1 }] };
      if (calls === 3) return { rows: [{ id: "session" }] };
      if (calls === 5) return { rows: [{ content: "# One provisional document", revision: 7 }] };
      return { rows: [] };
    } };
    const database = { transaction: (work: (transaction: PolicyTransaction) => Promise<unknown>) => work(tx as unknown as PolicyTransaction) };
    const service = new PolicyService(database as never);
    await assert.rejects(service.publishDraft(7, expectedActiveVersionId, actor), (error: unknown) =>
      error instanceof UnprocessableEntityException && (error.getResponse() as { code?: string }).code === "POLICY_BUNDLE_INVALID");
    assert.equal(calls, 5, "invalid draft must be rejected before checking or mutating either active-version path");
  }
});

test("new versions reject legacy, incomplete and duplicate-section content before touching the database", async () => {
  const service = new PolicyService(undefined);
  const untouchedTransaction = {} as PolicyTransaction;
  const duplicate = POLICY_DOCUMENTS.map(({ slug }, index) => ({ slug: index === 4 ? POLICY_DOCUMENTS[0].slug : slug, content: `# ${slug}` }));
  for (const content of ["# Single document", serializePolicyBundle([]), serializePolicyBundle(duplicate)]) {
    await assert.rejects(service.publishVersionInTransaction(untouchedTransaction, content, 1), (error: unknown) =>
      error instanceof UnprocessableEntityException && (error.getResponse() as { code?: string }).code === "POLICY_BUNDLE_INVALID");
  }
});
