import assert from "node:assert/strict";
import test from "node:test";
import { PolicyError } from "../src/policies/errors";
import { getPolicyAdapterForEnvironment } from "../src/policies/adapter";
import { createMockPolicyAdapter } from "../src/policies/mock-adapter";
import { PolicyManagementPage } from "../src/policies/policy-management-page";
import type { PolicyAdapter, PolicyDraft, PublishedPolicy } from "../src/policies/types";
import { BareShell, testing } from "./interaction-test-setup";

function renderPolicies(adapter: PolicyAdapter) {
  return testing.render(<PolicyManagementPage adapter={adapter} Shell={BareShell} />);
}

function draft(overrides: Partial<PolicyDraft> = {}): PolicyDraft {
  return { content: "# Saved draft\n\nSaved paragraph.", revision: 1, updatedAt: "2026-01-10T12:00:00.000Z", updatedBy: 1, ...overrides };
}

function published(version: number, overrides: Partial<PublishedPolicy> = {}): PublishedPolicy {
  return {
    versionId: `72000000-0000-4000-8000-${String(version).padStart(12, "0")}`,
    version,
    publishedAt: `2026-01-${String(Math.min(version, 28)).padStart(2, "0")}T12:00:00.000Z`,
    content: `# Published version ${version}\n\nOriginal version ${version} text.`,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise; });
  return { promise, resolve, reject };
}

test("stale draft revisions preserve typed text until the owner confirms loading the latest draft", async () => {
  let serverDraft = draft();
  let draftReads = 0;
  const current = published(1);
  const adapter: PolicyAdapter = {
    async getDraft() { draftReads += 1; return { ...serverDraft }; },
    async getDraftPreview() { return { ...serverDraft }; },
    async saveDraft() { throw new PolicyError("Stale revision", "POLICY_DRAFT_STALE", 409); },
    async getCurrent() { return current; },
    async publish() { throw new Error("not expected"); },
    async listHistory() { return [current]; },
    async getVersion() { return current; },
  };
  renderPolicies(adapter);
  const editor = await testing.screen.findByLabelText("Policy text (Markdown)") as HTMLTextAreaElement;
  assert.equal(editor.value, serverDraft.content);
  serverDraft = draft({ revision: 2, content: "# Newer saved draft\n\nApproved text from another session." });
  testing.fireEvent.change(editor, { target: { value: "# My local edits\n\nKeep these until I choose to reload." } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Save draft" }));
  await testing.screen.findByText("Policy changed in another session");
  assert.equal(editor.value, "# My local edits\n\nKeep these until I choose to reload.");
  assert.equal(draftReads, 1);

  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Load latest data" }));
  const reloadDialog = testing.screen.getByRole("dialog", { name: "Load the latest saved policy?" });
  assert.match(reloadDialog.textContent ?? "", /Your typed changes will be discarded/);
  testing.fireEvent.click(testing.within(reloadDialog).getByRole("button", { name: "Load latest draft" }));
  await testing.waitFor(() => assert.equal((testing.screen.getByLabelText("Policy text (Markdown)") as HTMLTextAreaElement).value, serverDraft.content));
  assert.equal(draftReads, 2);
});

test("draft save rejects duplicate submissions while the first save is pending", async () => {
  const base = createMockPolicyAdapter();
  const pending = deferred<void>();
  let calls = 0;
  const adapter: PolicyAdapter = {
    ...base,
    async saveDraft(content, expectedRevision) {
      calls += 1;
      await pending.promise;
      return base.saveDraft(content, expectedRevision);
    },
  };
  renderPolicies(adapter);
  const editor = await testing.screen.findByLabelText("Policy text (Markdown)");
  testing.fireEvent.change(editor, { target: { value: "# Complete policy\n\nAll terms are reviewed." } });
  const save = testing.screen.getByRole("button", { name: "Create draft" });
  testing.fireEvent.click(save);
  testing.fireEvent.click(save);
  assert.equal(calls, 1);
  assert.equal(save.hasAttribute("disabled"), true);
  await testing.act(async () => { pending.resolve(); await pending.promise; });
  await testing.screen.findByText(/Revision 1 is saved and ready to preview/);
  assert.equal(calls, 1);
  assert.match(testing.screen.getByLabelText("Saved policy preview").textContent ?? "", /Complete policy/);
});

test("invalid draft text is announced and is not sent to the adapter", async () => {
  const base = createMockPolicyAdapter();
  let calls = 0;
  const adapter: PolicyAdapter = {
    ...base,
    async saveDraft(content, revision) { calls += 1; return base.saveDraft(content, revision); },
  };
  renderPolicies(adapter);
  const editor = await testing.screen.findByLabelText("Policy text (Markdown)");
  testing.fireEvent.change(editor, { target: { value: "   \n" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Create draft" }));
  await testing.screen.findByText("Enter the business policy text before saving.");
  assert.equal(calls, 0);
  testing.fireEvent.change(editor, { target: { value: "# Complete policy\n\nReviewed terms." } });
  assert.equal(testing.screen.queryByText("Enter the business policy text before saving."), null);
});

test("failed draft save keeps text and can be retried", async () => {
  const base = createMockPolicyAdapter();
  let calls = 0;
  const adapter: PolicyAdapter = {
    ...base,
    async saveDraft(content, revision) {
      calls += 1;
      if (calls === 1) throw new PolicyError("Temporary failure", "TEMPORARY_FAILURE", 503);
      return base.saveDraft(content, revision);
    },
  };
  renderPolicies(adapter);
  const editor = await testing.screen.findByLabelText("Policy text (Markdown)") as HTMLTextAreaElement;
  const content = "# Policy terms\n\nReviewed text to keep.";
  testing.fireEvent.change(editor, { target: { value: content } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Create draft" }));
  await testing.screen.findByText("Draft could not be saved");
  assert.equal(editor.value, content);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Try saving again" }));
  await testing.screen.findByText(/Revision 1 is saved and ready to preview/);
  assert.equal(calls, 2);
});

test("workspace read failure is sanitized and retry reloads policy data", async () => {
  const base = createMockPolicyAdapter();
  let attempts = 0;
  const adapter: PolicyAdapter = {
    ...base,
    async getDraft() {
      attempts += 1;
      if (attempts === 1) throw new PolicyError("postgres://private:secret", "DATABASE_FAILURE", 503);
      return base.getDraft();
    },
  };
  renderPolicies(adapter);
  await testing.screen.findByText("Policy data could not be loaded");
  assert.equal(testing.screen.queryByText(/postgres|private|secret/), null);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Try again" }));
  await testing.screen.findByLabelText("Policy text (Markdown)");
  assert.equal(attempts, 2);
});

test("production policy adapter fails closed without the COD-404 authenticated BFF", async () => {
  let mockLoads = 0;
  const adapter = await getPolicyAdapterForEnvironment("production", async () => {
    mockLoads += 1;
    return createMockPolicyAdapter();
  });
  await assert.rejects(adapter.getDraft(), (error: unknown) => error instanceof PolicyError && error.status === 503 && error.code === "ADMIN_INTEGRATION_UNAVAILABLE");
  assert.equal(mockLoads, 0);
});

test("a failed publication leaves confirmation open and permits one retry", async () => {
  const base = createMockPolicyAdapter();
  await base.saveDraft("# Revised policy\n\nNew reviewed terms.", null);
  let calls = 0;
  const adapter: PolicyAdapter = {
    ...base,
    async publish(input) {
      calls += 1;
      if (calls === 1) throw new PolicyError("Temporary failure", "TEMPORARY_FAILURE", 503);
      return base.publish(input);
    },
  };
  renderPolicies(adapter);
  await testing.screen.findByLabelText("Policy text (Markdown)");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Review publication" }));
  const dialog = testing.screen.getByRole("dialog", { name: "Publish this policy version?" });
  testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Publish version" }));
  await testing.within(dialog).findByText("Publication failed");
  assert.ok(testing.screen.getByRole("dialog", { name: "Publish this policy version?" }));
  assert.equal(calls, 1);
  testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Publish version" }));
  await testing.screen.findByText("Version 2 published");
  await testing.waitFor(() => assert.equal(testing.screen.queryByRole("dialog", { name: "Publish this policy version?" }), null));
  assert.equal(calls, 2);
  assert.ok(testing.screen.getByText("Version 2 · Active"));
});

test("safe preview renders policy Markdown as elements while keeping raw HTML inert", async () => {
  const adapter = createMockPolicyAdapter();
  const content = "# Return terms\n\nUse **clear language**.\n\n<script>globalThis.compromised = true</script>";
  await adapter.saveDraft(content, null);
  renderPolicies(adapter);
  await testing.screen.findByRole("heading", { name: "Return terms" });
  const preview = testing.screen.getByLabelText("Saved policy preview");
  assert.ok(testing.within(preview).getByText("clear language", { selector: "strong" }));
  assert.equal(preview.querySelector("script"), null);
  assert.match(preview.textContent ?? "", /<script>globalThis\.compromised = true<\/script>/);
});

test("published history paginates by the last version without duplicates", async () => {
  const versions = Array.from({ length: 51 }, (_, index) => published(51 - index));
  const active = versions[0]!;
  const adapter: PolicyAdapter = {
    async getDraft() { return null; },
    async getDraftPreview() { throw new PolicyError("No draft", "POLICY_DRAFT_NOT_FOUND", 404); },
    async saveDraft() { throw new Error("not expected"); },
    async getCurrent() { return active; },
    async publish() { throw new Error("not expected"); },
    async listHistory(beforeVersion) { return versions.filter((row) => beforeVersion === undefined || row.version < beforeVersion).slice(0, 50); },
    async getVersion(versionId) {
      const found = versions.find((row) => row.versionId === versionId);
      if (!found) throw new PolicyError("Missing version", "POLICY_VERSION_NOT_FOUND", 404);
      return found;
    },
  };
  renderPolicies(adapter);
  await testing.screen.findByRole("button", { name: "View published version 2" });
  assert.equal(testing.screen.queryByRole("button", { name: "View published version 1" }), null);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Load older versions" }));
  await testing.screen.findByRole("button", { name: "View published version 1" });
  assert.equal(testing.screen.getAllByRole("button", { name: /^View published version / }).length, 51);
});

test("published history remains immutable and historical versions open read-only", async () => {
  const adapter = createMockPolicyAdapter();
  const versionOne = (await adapter.getCurrent())!;
  await adapter.saveDraft("# New policy\n\nNew approved terms.", null);
  const firstPublish = await adapter.publish({ expectedRevision: 1, expectedActiveVersionId: versionOne.versionId, confirm: true });
  const secondDraft = await adapter.saveDraft("# Another policy\n\nA later approved policy.", 2);
  await adapter.publish({ expectedRevision: secondDraft.revision, expectedActiveVersionId: firstPublish.versionId, confirm: true });

  renderPolicies(adapter);
  testing.fireEvent.click(await testing.screen.findByRole("button", { name: "View published version 1" }));
  const historic = await testing.screen.findByRole("region", { name: "Published version 1" });
  assert.match(historic.textContent ?? "", /Sample business policy/);
  assert.equal(historic.querySelector("textarea, input, button[type=submit]"), null);
  assert.equal((await adapter.getVersion(versionOne.versionId)).content, versionOne.content);
  assert.match((testing.screen.getByLabelText("Policy text (Markdown)") as HTMLTextAreaElement).value, /Another policy/);
});
