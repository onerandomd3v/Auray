import { PolicyError } from "../../../src/policies/errors";
import type { PolicyAdapter, PolicyDraft, PublishedPolicy } from "../../../src/policies/types";

const sampleActivePolicy: PublishedPolicy = Object.freeze({
  versionId: "71000000-0000-4000-8000-000000000001",
  version: 1,
  publishedAt: "2026-01-15T10:00:00.000Z",
  content: JSON.stringify({
    format: "auray-policy-bundle/v1",
    documents: [
      { slug: "terms-and-conditions", content: "# Terms and Conditions\n\nSample terms copy." },
      { slug: "returns-and-refund", content: "# Returns and Refund Policy\n\nSample returns copy." },
      { slug: "shipping-and-delivery", content: "# Shipping and Delivery Policy\n\nSample delivery copy." },
      { slug: "privacy", content: "# Privacy Policy\n\nSample privacy copy." },
      { slug: "cookies", content: "# Cookie Policy\n\nSample cookie copy." },
    ],
  }),
});

function copyPublished(policy: PublishedPolicy): PublishedPolicy {
  return { ...policy };
}

function copyDraft(draft: PolicyDraft | null): PolicyDraft | null {
  return draft ? { ...draft } : null;
}

export function createMockPolicyAdapter(initialPolicy: PublishedPolicy | null = sampleActivePolicy): PolicyAdapter {
  let draft: PolicyDraft | null = null;
  let current = initialPolicy ? copyPublished(initialPolicy) : null;
  const versions: PublishedPolicy[] = current ? [copyPublished(current)] : [];
  let nextId = current ? current.version + 1 : 1;

  return {
    async getDraft() { return copyDraft(draft); },
    async getDraftPreview() {
      if (!draft) throw new PolicyError("No draft is saved.", "POLICY_DRAFT_NOT_FOUND", 404);
      return { ...draft };
    },
    async saveDraft(content, expectedRevision) {
      if (typeof content !== "string" || content.trim().length === 0 || content.length > 100_000 || content.includes("\0")) {
        throw new PolicyError("The policy text is invalid.", "POLICY_CONTENT_INVALID", 422);
      }
      if ((draft?.revision ?? null) !== expectedRevision) {
        throw new PolicyError("The policy draft has changed.", "POLICY_DRAFT_STALE", 409);
      }
      draft = {
        content,
        revision: (draft?.revision ?? 0) + 1,
        updatedAt: new Date().toISOString(),
        updatedBy: null,
      };
      return { ...draft };
    },
    async getCurrent() { return current ? copyPublished(current) : null; },
    async publish(input) {
      if (!draft) throw new PolicyError("No draft is saved.", "POLICY_DRAFT_NOT_FOUND", 409);
      if (input.confirm !== true || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) {
        throw new PolicyError("Publication confirmation is invalid.", "POLICY_PUBLISH_PRECONDITION_INVALID", 422);
      }
      if (draft.revision !== input.expectedRevision) {
        throw new PolicyError("The policy draft has changed.", "POLICY_DRAFT_STALE", 409);
      }
      if ((current?.versionId ?? null) !== input.expectedActiveVersionId) {
        throw new PolicyError("The active version has changed.", "POLICY_ACTIVE_VERSION_STALE", 409);
      }
      if (current && draft.content === current.content) {
        throw new PolicyError("The draft is unchanged.", "POLICY_DRAFT_UNCHANGED", 409);
      }
      const id = String(nextId++).padStart(12, "0");
      const published: PublishedPolicy = Object.freeze({
        versionId: `71000000-0000-4000-8000-${id}`,
        version: (current?.version ?? 0) + 1,
        publishedAt: new Date().toISOString(),
        content: draft.content,
      });
      versions.unshift(published);
      current = copyPublished(published);
      draft = { ...draft, revision: draft.revision + 1, updatedAt: new Date().toISOString() };
      return copyPublished(published);
    },
    async listHistory(beforeVersion) {
      return versions.filter((entry) => beforeVersion === undefined || entry.version < beforeVersion).slice(0, 50).map(copyPublished);
    },
    async getVersion(versionId) {
      const version = versions.find((entry) => entry.versionId === versionId);
      if (!version) throw new PolicyError("The published version was not found.", "POLICY_VERSION_NOT_FOUND", 404);
      return copyPublished(version);
    },
  };
}

export const mockPolicyAdapter = createMockPolicyAdapter();
