import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PolicyError } from "../../src/policies/errors";
import { getPolicyAdapter } from "../../src/policies/adapter";
import { createMockPolicyAdapter, mockPolicyAdapter } from "../support/policies/mock-adapter";
import { createPolicyOperationGuard } from "../../src/policies/operation-guard";
import { PolicyManagementPage } from "../../src/policies/policy-management-page";
import type { PolicyAdapter, PolicyDraft, PublishedPolicy } from "../../src/policies/types";
import { policyDocuments } from "../../src/policies/bundle";
import { PolicyMarkdownPreview } from "../../src/policies/policy-markdown-preview";
import { BareShell, testing } from "../support/interaction-test-setup";

function renderPolicies(adapter: PolicyAdapter) {
  return testing.render(<PolicyManagementPage adapter={adapter} Shell={BareShell} />);
}

function draft(overrides: Partial<PolicyDraft> = {}): PolicyDraft {
  return { content: bundleContent("Saved paragraph."), revision: 1, updatedAt: "2026-01-10T12:00:00.000Z", updatedBy: 1, ...overrides };
}

function bundleContent(marker: string): string {
  return JSON.stringify({ format: "auray-policy-bundle/v1", documents: policyDocuments.map(({ slug, title }) => ({ slug, content: `# ${title}\n\n${marker}` })) });
}

function firstDocumentContent(serialized: string): string {
  return (JSON.parse(serialized) as { documents: Array<{ slug: string; content: string }> }).documents[0]!.content;
}

function fillAllDocuments(marker: string) {
  for (const document of policyDocuments) {
    testing.fireEvent.click(testing.screen.getByRole("tab", { name: new RegExp(document.title) }));
    testing.fireEvent.change(testing.screen.getByLabelText(`${document.title} content`), { target: { value: `# ${document.title}\n\n${marker}` } });
  }
  testing.fireEvent.click(testing.screen.getByRole("tab", { name: /Terms and Conditions/ }));
}

function published(version: number, overrides: Partial<PublishedPolicy> = {}): PublishedPolicy {
  return {
    versionId: `72000000-0000-4000-8000-${String(version).padStart(12, "0")}`,
    version,
    publishedAt: `2026-01-${String(Math.min(version, 28)).padStart(2, "0")}T12:00:00.000Z`,
    content: bundleContent(`Original version ${version} text.`),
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
  const editor = await testing.screen.findByLabelText("Terms and Conditions content") as HTMLTextAreaElement;
  assert.equal(editor.value, firstDocumentContent(serverDraft.content));
  serverDraft = draft({ revision: 2, content: bundleContent("Approved text from another session.") });
  testing.fireEvent.change(editor, { target: { value: "# terms-and-conditions\n\nKeep these until I choose to reload." } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Save draft" }));
  await testing.screen.findByText("Policy changed in another session");
  assert.match(editor.value, /Keep these until I choose to reload/);
  assert.equal(draftReads, 1);

  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Load latest data" }));
  const reloadDialog = testing.screen.getByRole("dialog", { name: "Load the latest saved policy?" });
  assert.match(reloadDialog.textContent ?? "", /Your typed changes will be discarded/);
  testing.fireEvent.click(testing.within(reloadDialog).getByRole("button", { name: "Load latest draft" }));
  await testing.waitFor(() => assert.equal((testing.screen.getByLabelText("Terms and Conditions content") as HTMLTextAreaElement).value, firstDocumentContent(serverDraft.content)));
  assert.equal(draftReads, 2);
});

test("a provisional single-document draft is hidden and must be replaced by a complete bundle", async () => {
  const adapter = createMockPolicyAdapter();
  const legacyContent = "# Historical single policy\n\nOriginal wording remains unchanged.";
  await adapter.saveDraft(legacyContent, null);
  let publishCalls = 0;
  const guardedAdapter: PolicyAdapter = { ...adapter, async publish(input) { publishCalls += 1; return adapter.publish(input); } };
  renderPolicies(guardedAdapter);
  await testing.screen.findByText("This draft cannot be edited in the current format");
  assert.doesNotMatch(document.body.textContent ?? "", /Original wording remains unchanged/);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Start a five-document draft" }));
  await testing.screen.findByLabelText("Terms and Conditions content");
  assert.equal(publishCalls, 0);
  assert.equal((await adapter.getDraft())?.content, legacyContent, "the owner must save the replacement explicitly");
});

test("draft preview shows working edits and published policy remains separately available", async () => {
  const adapter = createMockPolicyAdapter();
  const current = await adapter.getCurrent();
  assert.ok(current);
  renderPolicies(adapter);
  const editor = await testing.screen.findByLabelText("Terms and Conditions content") as HTMLTextAreaElement;
  testing.fireEvent.change(editor, { target: { value: "# Terms and Conditions\n\nUnsaved working text." } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Preview" }));
  assert.match(testing.screen.getByLabelText("Terms and Conditions preview").textContent ?? "", /Unsaved working text/);
  assert.equal(testing.screen.queryByText(/Sample terms copy/), null, "the draft preview does not substitute published copy");
  assert.ok(testing.screen.getByText(/Preview includes unsaved changes/));
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "View history" }));
  testing.fireEvent.click(await testing.screen.findByRole("button", { name: "View published version 1" }));
  await testing.screen.findByRole("heading", { name: "Published version 1" });
  assert.match(document.body.textContent ?? "", /Sample terms copy/, "published copy remains available in the labelled read-only history view");
});

test("discarding edits restores the saved draft or the empty draft baseline", async () => {
  const adapter = createMockPolicyAdapter();
  renderPolicies(adapter);
  let editor = await testing.screen.findByLabelText("Terms and Conditions content") as HTMLTextAreaElement;
  assert.equal(testing.screen.getByRole("button", { name: "Create draft" }).hasAttribute("disabled"), true, "the empty unsaved draft starts clean");
  testing.fireEvent.change(editor, { target: { value: "# Terms and Conditions\n\nUnsaved text." } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Discard edits" }));
  editor = testing.screen.getByLabelText("Terms and Conditions content") as HTMLTextAreaElement;
  assert.equal(editor.value, "", "discard without a saved draft restores the empty baseline");
  assert.equal(testing.screen.getByRole("button", { name: "Create draft" }).hasAttribute("disabled"), true);
  testing.cleanup();

  const savedAdapter = createMockPolicyAdapter();
  const savedContent = bundleContent("Saved wording to restore.");
  await savedAdapter.saveDraft(savedContent, null);
  renderPolicies(savedAdapter);
  editor = await testing.screen.findByLabelText("Terms and Conditions content") as HTMLTextAreaElement;
  testing.fireEvent.change(editor, { target: { value: "# Terms and Conditions\n\nAnother unsaved edit." } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Discard edits" }));
  editor = testing.screen.getByLabelText("Terms and Conditions content") as HTMLTextAreaElement;
  assert.equal(editor.value, firstDocumentContent(savedContent), "discard with a saved draft restores its saved content");
  assert.equal(testing.screen.queryByRole("button", { name: "Discard edits" }), null);
  testing.cleanup();
});

test("a draftless published view stays clearly labelled in published history", async () => {
  const adapter = createMockPolicyAdapter();
  renderPolicies(adapter);
  await testing.screen.findByLabelText("Terms and Conditions content");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Preview" }));
  assert.ok(testing.screen.getByText(/Previewing the new working draft/i));
  assert.ok(testing.screen.getByRole("tab", { name: /Terms and Conditions, Needs text/ }));
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "View history" }));
  testing.fireEvent.click(await testing.screen.findByRole("button", { name: "View published version 1" }));
  await testing.screen.findByRole("heading", { name: "Published version 1" });
  assert.match(document.body.textContent ?? "", /Sample terms copy/);
  assert.ok(testing.screen.getByText(/Read only/));
  testing.fireEvent.click(testing.screen.getByRole("tab", { name: /Privacy Policy/ }));
  assert.ok(testing.screen.getAllByRole("heading", { name: "Privacy Policy" }).length > 0);
  assert.equal(await adapter.getDraft(), null);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Edit" }));
  assert.equal((testing.screen.getByLabelText("Privacy Policy content") as HTMLTextAreaElement).value, "", "editing starts a new empty draft instead of changing the published copy");
  assert.equal(await adapter.getDraft(), null, "starting an empty draft does not copy or save the active policy");
  testing.cleanup();
});

test("oversized serialized bundle stays intact and every unsaved document remains editable", async () => {
  const adapter = createMockPolicyAdapter();
  renderPolicies(adapter);
  await testing.screen.findByLabelText("Terms and Conditions content");
  const longText = "x".repeat(20_000);
  for (const document of policyDocuments) {
    testing.fireEvent.click(testing.screen.getByRole("tab", { name: new RegExp(document.title) }));
    testing.fireEvent.change(testing.screen.getByLabelText(`${document.title} content`), { target: { value: `# ${document.title}\n\n${longText}` } });
  }
  assert.match(testing.screen.getByRole("alert").textContent ?? "", /complete policy bundle exceeds 100,000 characters/i);
  for (const document of policyDocuments) {
    testing.fireEvent.click(testing.screen.getByRole("tab", { name: new RegExp(document.title) }));
    assert.equal((testing.screen.getByLabelText(`${document.title} content`) as HTMLTextAreaElement).value, `# ${document.title}\n\n${longText}`);
  }
});

test("policy editor tabs use roving focus and support arrow, Home and End keys", async () => {
  renderPolicies(createMockPolicyAdapter());
  await testing.screen.findByLabelText("Terms and Conditions content");
  const tabs = policyDocuments.map(({ title }) => testing.screen.getByRole("tab", { name: new RegExp(title) }));
  assert.deepEqual(tabs.map((tab) => (tab as HTMLButtonElement).tabIndex), [0, -1, -1, -1, -1]);
  tabs[0]!.focus();
  testing.fireEvent.keyDown(tabs[0]!, { key: "ArrowDown" });
  assert.equal(document.activeElement, tabs[1]);
  assert.equal(tabs[1]!.getAttribute("aria-selected"), "true");
  testing.fireEvent.keyDown(tabs[1]!, { key: "ArrowUp" });
  assert.equal(document.activeElement, tabs[0]);
  testing.fireEvent.keyDown(tabs[0]!, { key: "End" });
  assert.equal(document.activeElement, tabs[4]);
  testing.fireEvent.keyDown(tabs[4]!, { key: "Home" });
  assert.equal(document.activeElement, tabs[0]);
});

test("Admin Markdown preview recognizes pipe dividers linearly and leaves sentence punctuation outside links", () => {
  const content = `Introductory line\n${" ".repeat(32_000)}x\n\nA | B\n:--- | ---:\nleft | right\n\nC | D\n--- | ---\nfoo | bar\n\nSee https://example.test/refunds.`;
  const html = renderToStaticMarkup(<PolicyMarkdownPreview content={content} />);
  assert.equal((html.match(/<table/g) ?? []).length, 2);
  assert.match(html, /href="https:\/\/example\.test\/refunds"/);
  assert.match(html, /<\/a>\.<\/span>/);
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
  await testing.screen.findByLabelText("Terms and Conditions content");
  fillAllDocuments("All terms are reviewed.");
  const save = testing.screen.getByRole("button", { name: "Create draft" });
  testing.fireEvent.click(save);
  testing.fireEvent.click(save);
  assert.equal(calls, 1);
  assert.equal(save.hasAttribute("disabled"), true);
  await testing.act(async () => { pending.resolve(); await pending.promise; });
  await testing.screen.findByText(/The saved draft is ready for review/);
  assert.equal(calls, 1);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Preview" }));
  assert.match(testing.screen.getByLabelText("Terms and Conditions preview").textContent ?? "", /All terms are reviewed/);
});

test("invalid draft text is announced and is not sent to the adapter", async () => {
  const base = createMockPolicyAdapter();
  let calls = 0;
  const adapter: PolicyAdapter = {
    ...base,
    async saveDraft(content, revision) { calls += 1; return base.saveDraft(content, revision); },
  };
  renderPolicies(adapter);
  const editor = await testing.screen.findByLabelText("Terms and Conditions content") as HTMLTextAreaElement;
  testing.fireEvent.change(editor, { target: { value: "# Terms and Conditions\n\nIncomplete text." } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Create draft" }));
  await testing.screen.findByText("Complete the Returns and Refund Policy before saving or publishing.");
  assert.equal(calls, 0);
  fillAllDocuments("Reviewed terms.");
  assert.equal(testing.screen.queryByText("Complete the Returns and Refund Policy before saving or publishing."), null);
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
  await testing.screen.findByLabelText("Terms and Conditions content");
  fillAllDocuments("Reviewed text to keep.");
  const content = bundleContent("Reviewed text to keep.");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Create draft" }));
  await testing.screen.findByText("Draft could not be saved");
  assert.equal((testing.screen.getByLabelText("Terms and Conditions content") as HTMLTextAreaElement).value, firstDocumentContent(content));
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Try saving again" }));
  await testing.screen.findByText(/The saved draft is ready for review/);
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
  await testing.screen.findByLabelText("Terms and Conditions content");
  assert.equal(attempts, 2);
});

test("the runtime policy adapter ignores the obsolete mock mode flag", async () => {
  process.env.NEXT_PUBLIC_ADMIN_DATA_MODE = "mock";
  const adapter = await getPolicyAdapter();
  assert.notEqual(adapter, mockPolicyAdapter);
  delete process.env.NEXT_PUBLIC_ADMIN_DATA_MODE;
});

test("the owner can review and publish the first policy from an empty workspace", async () => {
  const adapter = createMockPolicyAdapter(null);
  await adapter.saveDraft(bundleContent("These are the terms customers will review."), null);
  renderPolicies(adapter);
  await testing.screen.findByLabelText("Terms and Conditions content");
  assert.ok(testing.screen.getByText("Checkout is unavailable until the first policy is published"));
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Review and publish" }));
  const dialog = testing.screen.getByRole("dialog", { name: "Publish the initial policy?" });
  assert.match(dialog.textContent ?? "", /no policy is active yet/i);
  assert.match(dialog.textContent ?? "", /These are the terms customers will review/);
  testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Publish initial policy" }));
  await testing.screen.findByText("Version 1 published");
  assert.ok(testing.screen.getByText("Published version 1"));
});

test("a failed publication leaves confirmation open and permits one retry", async () => {
  const base = createMockPolicyAdapter();
  await base.saveDraft(bundleContent("New reviewed terms."), null);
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
  await testing.screen.findByLabelText("Terms and Conditions content");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Review and publish" }));
  const dialog = testing.screen.getByRole("dialog", { name: "Publish this policy version?" });
  testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Publish version" }));
  await testing.within(dialog).findByText("Publication failed");
  assert.ok(testing.screen.getByRole("dialog", { name: "Publish this policy version?" }));
  assert.equal(calls, 1);
  testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Publish version" }));
  await testing.screen.findByText("Version 2 published");
  await testing.waitFor(() => assert.equal(testing.screen.queryByRole("dialog", { name: "Publish this policy version?" }), null));
  assert.equal(calls, 2);
  assert.ok(testing.screen.getByText("Published version 2"));
});

test("safe preview renders policy Markdown as elements while keeping raw HTML inert", async () => {
  const adapter = createMockPolicyAdapter();
  const content = JSON.stringify({ format: "auray-policy-bundle/v1", documents: policyDocuments.map(({ slug }, index) => ({ slug, content: index === 0 ? "# Return terms\n\nUse **clear language**.\n\n<script>globalThis.compromised = true</script>" : `# ${slug}\n\nReviewed` })) });
  await adapter.saveDraft(content, null);
  renderPolicies(adapter);
  await testing.screen.findByRole("heading", { name: "Terms and Conditions" });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Preview" }));
  const preview = testing.screen.getByLabelText("Terms and Conditions preview");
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
  testing.fireEvent.click(await testing.screen.findByRole("button", { name: "View history" }));
  await testing.screen.findByRole("button", { name: "View published version 2" });
  assert.equal(testing.screen.queryByRole("button", { name: "View published version 1" }), null);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Load older versions" }));
  await testing.screen.findByRole("button", { name: "View published version 1" });
  assert.equal(testing.screen.getAllByRole("button", { name: /^View published version / }).length, 51);
});

test("published history remains immutable and historical versions open read-only", async () => {
  const adapter = createMockPolicyAdapter();
  const versionOne = (await adapter.getCurrent())!;
  await adapter.saveDraft(bundleContent("New approved terms."), null);
  const firstPublish = await adapter.publish({ expectedRevision: 1, expectedActiveVersionId: versionOne.versionId, confirm: true });
  const secondDraft = await adapter.saveDraft(bundleContent("A later approved policy."), 2);
  await adapter.publish({ expectedRevision: secondDraft.revision, expectedActiveVersionId: firstPublish.versionId, confirm: true });

  renderPolicies(adapter);
  testing.fireEvent.click(await testing.screen.findByRole("button", { name: "View history" }));
  testing.fireEvent.click(await testing.screen.findByRole("button", { name: "View published version 1" }));
  const historic = await testing.screen.findByRole("region", { name: "Published version 1" });
  assert.match(historic.textContent ?? "", /Sample terms copy/);
  assert.equal(historic.querySelector("textarea, input, button[type=submit]"), null);
  assert.equal((await adapter.getVersion(versionOne.versionId)).content, versionOne.content);
  assert.match((testing.screen.getByLabelText("Terms and Conditions content") as HTMLTextAreaElement).value, /A later approved policy/);
});

test("save, publish, and refresh share one duplicate-safe operation guard", () => {
  const guard = createPolicyOperationGuard();
  const save = guard.begin("save");
  assert.equal(guard.current()?.kind, "save");
  assert.equal(guard.begin("save"), null);
  assert.equal(guard.begin("publish"), null);
  assert.equal(guard.begin("refresh"), null);
  assert.equal(guard.finish({ kind: "save", id: Symbol("stale") }), false);
  assert.equal(guard.finish(save!), true);

  const publish = guard.begin("publish");
  assert.equal(guard.current()?.kind, "publish");
  assert.equal(guard.begin("refresh"), null);
  assert.equal(guard.finish(publish!), true);
  const refresh = guard.begin("refresh");
  assert.equal(guard.current()?.kind, "refresh");
  assert.equal(guard.begin("save"), null);
  assert.equal(guard.finish(refresh!), true);
  assert.equal(guard.current(), null);
});

test("a workspace refresh waits for a pending draft save before replacing editor state", async () => {
  const base = createMockPolicyAdapter();
  await base.saveDraft(bundleContent("Current saved terms."), null);
  const pendingSave = deferred<PolicyDraft>();
  let latestWorkspaceReads = 0;
  const savingAdapter: PolicyAdapter = {
    ...base,
    async saveDraft() { return pendingSave.promise; },
  };
  const latestDraft = draft({ revision: 6, content: bundleContent("Authoritative saved terms.") });
  const latestAdapter: PolicyAdapter = {
    ...base,
    async getDraft() { latestWorkspaceReads += 1; return latestDraft; },
    async getDraftPreview() { return latestDraft; },
  };
  const view = testing.render(<PolicyManagementPage adapter={savingAdapter} Shell={BareShell} />);
  const editor = await testing.screen.findByLabelText("Terms and Conditions content") as HTMLTextAreaElement;
  testing.fireEvent.change(editor, { target: { value: "# Submitted policy\n\nSubmitted terms." } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Save draft" }));
  await testing.waitFor(() => assert.equal(editor.disabled, true));
  view.rerender(<PolicyManagementPage adapter={latestAdapter} Shell={BareShell} />);
  assert.equal(latestWorkspaceReads, 0);

  await testing.act(async () => {
    pendingSave.resolve(await base.saveDraft(bundleContent("Submitted terms."), 1));
    await pendingSave.promise;
  });
  await testing.waitFor(() => assert.equal((testing.screen.getByLabelText("Terms and Conditions content") as HTMLTextAreaElement).value, firstDocumentContent(latestDraft.content)));
  assert.equal(latestWorkspaceReads, 1);
  assert.equal((testing.screen.getByLabelText("Terms and Conditions content") as HTMLTextAreaElement).disabled, false);
});

test("a superseding workspace refresh ignores stale results and releases its loading state", async () => {
  const firstDraft = deferred<PolicyDraft | null>();
  const first = createMockPolicyAdapter();
  const firstAdapter: PolicyAdapter = {
    ...first,
    async getDraft() { return firstDraft.promise; },
  };
  const latestDraft = draft({ revision: 2, content: bundleContent("Current draft text.") });
  const second = createMockPolicyAdapter();
  const secondAdapter: PolicyAdapter = {
    ...second,
    async getDraft() { return latestDraft; },
    async getDraftPreview() { return latestDraft; },
  };
  const view = testing.render(<PolicyManagementPage adapter={firstAdapter} Shell={BareShell} />);
  await testing.screen.findByText("Loading policy management");
  view.rerender(<PolicyManagementPage adapter={secondAdapter} Shell={BareShell} />);
  await testing.act(async () => { firstDraft.resolve(draft({ content: bundleContent("Stale workspace") })); await firstDraft.promise; });

  const editor = await testing.screen.findByLabelText("Terms and Conditions content") as HTMLTextAreaElement;
  await testing.waitFor(() => assert.equal(editor.value, firstDocumentContent(latestDraft.content)));
  assert.equal(editor.disabled, false);
  assert.equal(testing.screen.queryByText("Loading policy management"), null);
  assert.equal(testing.screen.queryByRole("heading", { name: "Stale workspace" }), null);
});

test("switching back to the in-flight adapter starts a fresh workspace read instead of leaving loading stuck", async () => {
  const firstDraft = deferred<PolicyDraft | null>();
  const oldAdapterBase = createMockPolicyAdapter();
  let oldDraftReads = 0;
  const oldAdapter: PolicyAdapter = {
    ...oldAdapterBase,
    async getDraft() {
      oldDraftReads += 1;
      return oldDraftReads === 1 ? firstDraft.promise : draft({ revision: 3, content: bundleContent("Refreshed original workspace") });
    },
    async getDraftPreview() { return draft({ revision: 3, content: bundleContent("Refreshed original workspace") }); },
  };
  const newAdapterBase = createMockPolicyAdapter();
  const newAdapter: PolicyAdapter = { ...newAdapterBase };
  const view = testing.render(<PolicyManagementPage adapter={oldAdapter} Shell={BareShell} />);
  await testing.screen.findByText("Loading policy management");

  view.rerender(<PolicyManagementPage adapter={newAdapter} Shell={BareShell} />);
  view.rerender(<PolicyManagementPage adapter={oldAdapter} Shell={BareShell} />);
  await testing.act(async () => { firstDraft.resolve(draft({ content: bundleContent("Obsolete original response") })); await firstDraft.promise; });

  const editor = await testing.screen.findByLabelText("Terms and Conditions content") as HTMLTextAreaElement;
  await testing.waitFor(() => assert.equal(editor.value, firstDocumentContent(bundleContent("Refreshed original workspace"))));
  assert.equal(oldDraftReads, 2);
  assert.equal(testing.screen.queryByText("Loading policy management"), null);
});

test("workspace refresh refuses a preview from a different draft revision", async () => {
  const savedDraft = draft({ revision: 4, content: bundleContent("Draft revision four") });
  const adapter: PolicyAdapter = {
    async getDraft() { return savedDraft; },
    async getDraftPreview() { return draft({ revision: 5, content: bundleContent("Preview revision five") }); },
    async saveDraft() { throw new Error("not expected"); },
    async getCurrent() { return published(1); },
    async publish() { throw new Error("not expected"); },
    async listHistory() { return [published(1)]; },
    async getVersion() { return published(1); },
  };
  renderPolicies(adapter);
  await testing.screen.findByText("Policy data could not be loaded");
  assert.match(testing.screen.getByRole("alert").textContent ?? "", /saved draft changed while its preview was loading/i);
  assert.equal(testing.screen.queryByLabelText("Terms and Conditions content"), null);
  assert.equal(testing.screen.queryByText("Preview revision five"), null);
});

test("invalidated history pages cannot append stale rows or leave loading stuck", async () => {
  const initialDraft = draft({ content: bundleContent("Reviewed for publication.") });
  const initialCurrent = published(51);
  const versions = Array.from({ length: 50 }, (_, index) => published(51 - index));
  const olderPage = deferred<readonly PublishedPolicy[]>();
  let savedDraft = initialDraft;
  let current = initialCurrent;
  const adapter: PolicyAdapter = {
    async getDraft() { return savedDraft; },
    async getDraftPreview() { return savedDraft; },
    async saveDraft() { throw new Error("not expected"); },
    async getCurrent() { return current; },
    async publish(input) {
      assert.equal(input.expectedRevision, 1);
      assert.equal(input.expectedActiveVersionId, initialCurrent.versionId);
      current = published(52);
      savedDraft = draft({ revision: 2, content: initialDraft.content });
      return current;
    },
    async listHistory(beforeVersion) {
      if (beforeVersion !== undefined) return olderPage.promise;
      return [current, ...versions.filter((row) => row.version < current.version)].slice(0, 50);
    },
    async getVersion(versionId) { return versions.find((row) => row.versionId === versionId) ?? published(52); },
  };
  renderPolicies(adapter);
  testing.fireEvent.click(await testing.screen.findByRole("button", { name: "View history" }));
  await testing.screen.findByRole("button", { name: "View published version 2" });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Load older versions" }));
  await testing.screen.findByRole("button", { name: "Loading older versions…" });

  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Review and publish" }));
  const dialog = testing.screen.getByRole("dialog", { name: "Publish this policy version?" });
  testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Publish version" }));
  await testing.screen.findByText("Version 52 published");
  await testing.waitFor(() => assert.equal(testing.screen.queryByRole("button", { name: "Loading older versions…" }), null));

  await testing.act(async () => { olderPage.resolve([published(1)]); await olderPage.promise; });
  assert.equal(testing.screen.queryByRole("button", { name: "View published version 1" }), null);
  assert.equal(testing.screen.getAllByRole("button", { name: /^View published version / }).length, 50);
});

test("publication freezes the editor until the exact reviewed publication refresh completes", async () => {
  const base = createMockPolicyAdapter();
  const initial = await base.getCurrent();
  const reviewedContent = bundleContent("Text that must not be replaced.");
  await base.saveDraft(reviewedContent, null);
  const publishResponse = deferred<PublishedPolicy>();
  const refreshDraft = deferred<PolicyDraft | null>();
  let publishing = false;
  const adapter: PolicyAdapter = {
    ...base,
    async publish(input) {
      assert.deepEqual(input, { expectedRevision: 1, expectedActiveVersionId: initial!.versionId, confirm: true });
      publishing = true;
      return publishResponse.promise;
    },
    async getDraft() {
      if (publishing) return refreshDraft.promise;
      return base.getDraft();
    },
  };
  renderPolicies(adapter);
  const editor = await testing.screen.findByLabelText("Terms and Conditions content") as HTMLTextAreaElement;
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Review and publish" }));
  const dialog = testing.screen.getByRole("dialog", { name: "Publish this policy version?" });
  assert.match(dialog.textContent ?? "", /reviewed draft revision 1 against active version 1/i);
  assert.match(dialog.textContent ?? "", /Text that must not be replaced/);
  testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Publish version" }));
  await testing.waitFor(() => assert.equal(editor.disabled, true));
  testing.fireEvent.change(editor, { target: { value: "# Unsaved text" } });
  assert.equal(editor.value, firstDocumentContent(reviewedContent));

  const published = await base.publish({ expectedRevision: 1, expectedActiveVersionId: initial!.versionId, confirm: true });
  await testing.act(async () => { publishResponse.resolve(published); await publishResponse.promise; });
  await testing.waitFor(() => assert.equal(testing.screen.queryByRole("dialog", { name: "Publish this policy version?" }), null));
  await testing.screen.findByText("Loading policy management");
  const refreshedDraft = await base.getDraft();
  assert.ok(refreshedDraft);
  await testing.act(async () => { refreshDraft.resolve(refreshedDraft); await refreshDraft.promise; });
  await testing.screen.findByText("Version 2 published");
  await testing.waitFor(() => assert.match((testing.screen.getByLabelText("Terms and Conditions content") as HTMLTextAreaElement).value, /Text that must not be replaced/));
  assert.doesNotMatch((testing.screen.getByLabelText("Terms and Conditions content") as HTMLTextAreaElement).value, /Unsaved text/);
});

test("publication submits the reviewed draft revision and active version even if they change afterward", async () => {
  const initialDraft = draft({ revision: 7, content: bundleContent("Reviewed revision seven") });
  const initialCurrent = published(9);
  let serverDraft = initialDraft;
  let serverCurrent = initialCurrent;
  const requests: Array<{ expectedRevision: number; expectedActiveVersionId: string | null; confirm: true }> = [];
  const adapter: PolicyAdapter = {
    async getDraft() { return serverDraft; },
    async getDraftPreview() { return serverDraft; },
    async saveDraft() { throw new Error("not expected"); },
    async getCurrent() { return serverCurrent; },
    async publish(input) { requests.push(input); throw new PolicyError("stale", "POLICY_DRAFT_STALE", 409); },
    async listHistory() { return [initialCurrent]; },
    async getVersion() { return initialCurrent; },
  };
  renderPolicies(adapter);
  await testing.screen.findByLabelText("Terms and Conditions content");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Review and publish" }));
  const dialog = testing.screen.getByRole("dialog", { name: "Publish this policy version?" });
  assert.match(dialog.textContent ?? "", /reviewed draft revision 7 against active version 9/i);
  serverDraft = draft({ revision: 8, content: bundleContent("A different saved revision") });
  serverCurrent = published(10);
  testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Publish version" }));
  await testing.within(dialog).findByText("Policy changed before publication");
  assert.deepEqual(requests, [{ expectedRevision: 7, expectedActiveVersionId: initialCurrent.versionId, confirm: true }]);
  assert.ok(testing.screen.getByRole("dialog", { name: "Publish this policy version?" }));
});
