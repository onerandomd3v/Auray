import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { ConflictException, UnprocessableEntityException } from "@nestjs/common";
import { INITIAL_POLICY_CONTENT_SHA256, INITIAL_POLICY_FILE_PATH, PolicyService, type PolicyTransaction } from "../../src/policies/policy.service.js";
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
  assert.equal(validatePolicyBundle("# Legacy policy"), false);
});

test("the historical source remains hash-pinned but can no longer activate", async () => {
  const legacy = await readFile(new URL(INITIAL_POLICY_FILE_PATH, root), "utf8");
  assert.equal(INITIAL_POLICY_CONTENT_SHA256, "8a49586dfced74433b143b398240b7cebde6bb8bb0bbeb158cee27d9e2e7966b");
  await assert.rejects(new PolicyService(undefined).activateInitialPolicy(legacy), (error: unknown) =>
    error instanceof ConflictException && (error.getResponse() as { code?: string }).code === "INITIAL_POLICY_ACTIVATION_RETIRED");
});

test("new versions reject legacy, incomplete and duplicate-section content before touching the database", async () => {
  const service = new PolicyService(undefined);
  const untouchedTransaction = {} as PolicyTransaction;
  const duplicate = POLICY_DOCUMENTS.map(({ slug }, index) => ({ slug: index === 4 ? POLICY_DOCUMENTS[0].slug : slug, content: `# ${slug}` }));
  for (const content of ["# Legacy policy", serializePolicyBundle([]), serializePolicyBundle(duplicate)]) {
    await assert.rejects(service.publishVersionInTransaction(untouchedTransaction, content, 1), (error: unknown) =>
      error instanceof UnprocessableEntityException && (error.getResponse() as { code?: string }).code === "POLICY_BUNDLE_INVALID");
  }
});
