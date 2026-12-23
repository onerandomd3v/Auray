"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ComponentType, FormEvent, ReactNode } from "react";
import { Alert, Badge, EmptyState, LoadingSkeleton } from "../components/feedback";
import { AdminShell } from "../components/admin-shell";
import { Button } from "../components/button";
import { ConfirmationDialog } from "../components/confirmation-dialog";
import { DataTable } from "../components/data-table";
import { PageHeader } from "../components/page-header";
import { createPolicyOperationGuard, type PolicyOperationKind, type PolicyOperationLease } from "./operation-guard";
import { isPolicyConflict, policyApiErrorMessage, PolicyError } from "./errors";
import { PolicyBundleEditor } from "./policy-bundle-editor";
import { PolicyBundlePreview } from "./policy-bundle-preview";
import { createEmptyPolicyBundle, policyDocuments, serializePolicyBundleDraft, validatePolicyBundleDraft, type PolicyDocumentSlug } from "./bundle";
import { usePolicyAdapter } from "./use-policy-adapter";
import type { PolicyAdapter, PolicyDraft, PublishedPolicy } from "./types";

const maximumPolicyLength = 100_000;
const emptyDraftContent = serializePolicyBundleDraft(createEmptyPolicyBundle());
type ShellComponent = ComponentType<{ children: ReactNode }>;
type PublicationReview = Readonly<{
  draftRevision: number;
  draftContent: string;
  activeVersionId: string | null;
  activeVersion: number | null;
}>;
type QueuedWorkspaceRefresh = Readonly<{ adapter: PolicyAdapter; replaceEditor: boolean }>;

export function PolicyManagementPage({ adapter: providedAdapter, Shell = AdminShell }: {
  adapter?: PolicyAdapter;
  Shell?: ShellComponent;
} = {}) {
  const integration = usePolicyAdapter();
  const adapter = providedAdapter ?? integration.adapter;
  const adapterError = providedAdapter ? null : integration.error;

  const [draft, setDraft] = useState<PolicyDraft | null>(null);
  const [draftContent, setDraftContent] = useState("");
  const draftContentRef = useRef("");
  const [selectedPolicySlug, setSelectedPolicySlug] = useState<PolicyDocumentSlug>(policyDocuments[0].slug);
  const [editorMode, setEditorMode] = useState<"edit" | "preview">("edit");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [current, setCurrent] = useState<PublishedPolicy | null>(null);
  const [workspaceLoading, setWorkspaceLoading] = useState(true);
  const [workspaceError, setWorkspaceError] = useState<unknown>(null);
  const [workspaceAttempt, setWorkspaceAttempt] = useState(0);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [activeOperation, setActiveOperation] = useState<PolicyOperationKind | null>(null);
  const [draftNeedsReload, setDraftNeedsReload] = useState(false);
  const [conflictError, setConflictError] = useState<unknown>(null);
  const [confirmReloadOpen, setConfirmReloadOpen] = useState(false);
  const [publishDialogOpen, setPublishDialogOpen] = useState(false);
  const [publicationReview, setPublicationReview] = useState<PublicationReview | null>(null);
  const [publishError, setPublishError] = useState<unknown>(null);
  const [publishedSuccess, setPublishedSuccess] = useState<number | null>(null);
  const [postPublishRefreshError, setPostPublishRefreshError] = useState(false);
  const [history, setHistory] = useState<readonly PublishedPolicy[]>([]);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<unknown>(null);
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null);
  const [selectedVersion, setSelectedVersion] = useState<PublishedPolicy | null>(null);
  const [selectedVersionLoading, setSelectedVersionLoading] = useState(false);
  const [selectedVersionError, setSelectedVersionError] = useState<unknown>(null);
  const workspaceSequence = useRef(0);
  const historySequence = useRef(0);
  const detailSequence = useRef(0);
  const operationGuard = useRef<ReturnType<typeof createPolicyOperationGuard> | null>(null);
  operationGuard.current ??= createPolicyOperationGuard();
  const activeOperationRef = useRef<{ lease: PolicyOperationLease; adapter: PolicyAdapter | null; promise?: Promise<void> } | null>(null);
  const adapterRef = useRef(adapter);
  adapterRef.current = adapter;
  const queuedWorkspaceRefresh = useRef<QueuedWorkspaceRefresh | null>(null);
  const loadWorkspaceRef = useRef<(replaceEditor?: boolean) => Promise<void>>(() => Promise.resolve());

  function beginOperation(kind: PolicyOperationKind, requestAdapter: PolicyAdapter | null = adapter): PolicyOperationLease | null {
    const lease = operationGuard.current?.begin(kind) ?? null;
    if (!lease) return null;
    activeOperationRef.current = { lease, adapter: requestAdapter };
    setActiveOperation(kind);
    return lease;
  }

  function finishOperation(lease: PolicyOperationLease) {
    const active = activeOperationRef.current;
    if (active?.lease.id !== lease.id || !operationGuard.current?.finish(lease)) return;
    activeOperationRef.current = null;
    setActiveOperation(null);
    const queued = queuedWorkspaceRefresh.current;
    queuedWorkspaceRefresh.current = null;
    if (queued && adapterRef.current === queued.adapter) {
      queueMicrotask(() => {
        if (adapterRef.current === queued.adapter) void loadWorkspaceRef.current(queued.replaceEditor);
      });
    }
  }

  const readWorkspace = useCallback(async (
    requestAdapter: PolicyAdapter,
    replaceEditor: boolean,
    requestId: number,
    afterPublish = false,
  ) => {
    const isCurrentRequest = () => requestId === workspaceSequence.current && adapterRef.current === requestAdapter;
    historySequence.current += 1;
    setHistoryLoading(false);
    setHistoryError(null);
    detailSequence.current += 1;
    setSelectedVersionLoading(false);
    setWorkspaceLoading(true);
    setWorkspaceError(null);
    setConflictError(null);
    try {
      const [nextDraft, nextCurrent, nextHistory] = await Promise.all([
        requestAdapter.getDraft(),
        requestAdapter.getCurrent(),
        requestAdapter.listHistory(),
      ]);
      const nextPreview = nextDraft ? await requestAdapter.getDraftPreview() : null;
      if (nextDraft && nextPreview && (nextPreview.revision !== nextDraft.revision || nextPreview.content !== nextDraft.content)) {
        throw new PolicyError("The saved draft preview no longer matches the draft revision.", "POLICY_PREVIEW_STALE", 409);
      }
      if (!isCurrentRequest()) return;
      setDraft(nextDraft);
      if (replaceEditor) {
        const content = nextDraft?.content ?? emptyDraftContent;
        draftContentRef.current = content;
        setDraftContent(content);
      }
      setCurrent(nextCurrent);
      setHistory([...nextHistory]);
      setHistoryHasMore(nextHistory.length >= 50);
      setDraftNeedsReload(false);
      if (!afterPublish) {
        setPostPublishRefreshError(false);
        setPublishedSuccess(null);
      }
    } catch (error) {
      if (!isCurrentRequest()) return;
      if (afterPublish) setPostPublishRefreshError(true);
      else setWorkspaceError(error);
    } finally {
      if (isCurrentRequest()) setWorkspaceLoading(false);
    }
  }, []);

  const loadWorkspace = useCallback((replaceEditor = true): Promise<void> => {
    if (!adapter) return Promise.resolve();
    const active = activeOperationRef.current;
    if (active) {
      if (active.lease.kind === "refresh" && active.adapter === adapter && active.promise && !queuedWorkspaceRefresh.current) return active.promise;
      queuedWorkspaceRefresh.current = { adapter, replaceEditor };
      if (active.lease.kind === "refresh") {
        workspaceSequence.current += 1;
        historySequence.current += 1;
        setHistoryLoading(false);
        detailSequence.current += 1;
        setSelectedVersionLoading(false);
        setWorkspaceLoading(true);
      }
      return active.promise ?? Promise.resolve();
    }

    const lease = beginOperation("refresh", adapter);
    if (!lease) return Promise.resolve();
    const requestId = ++workspaceSequence.current;
    const promise = readWorkspace(adapter, replaceEditor, requestId).finally(() => finishOperation(lease));
    const current = activeOperationRef.current;
    if (current?.lease.id === lease.id) current.promise = promise;
    return promise;
  }, [adapter, readWorkspace]);
  loadWorkspaceRef.current = loadWorkspace;

  useEffect(() => {
    if (adapter) void loadWorkspace(true);
  }, [adapter, loadWorkspace, workspaceAttempt]);

  const saving = activeOperation === "save";
  const publishing = activeOperation === "publish";
  const operationBusy = activeOperation !== null;
  const dirty = draftContent !== (draft?.content ?? emptyDraftContent);
  const sameAsCurrent = Boolean(current && draft && draft.content === current.content);

  async function saveDraft(event?: Pick<FormEvent<HTMLFormElement>, "preventDefault">) {
    event?.preventDefault();
    if (!adapter || operationBusy || draftNeedsReload || publishDialogOpen) return;
    const submittedContent = draftContentRef.current;
    const invalid = validatePolicyContent(submittedContent);
    setValidationError(invalid);
    if (invalid) return;
    const lease = beginOperation("save", adapter);
    if (!lease) return;
    const expectedRevision = draft?.revision ?? null;
    setSaveError(null);
    setSaveSuccess(false);
    setConflictError(null);
    try {
      const saved = await adapter.saveDraft(submittedContent, expectedRevision);
      setDraft(saved);
      if (draftContentRef.current === submittedContent) {
        draftContentRef.current = saved.content;
        setDraftContent(saved.content);
      }
      setSaveSuccess(true);
      setDraftNeedsReload(false);
    } catch (error) {
      setSaveError(error);
      if (isPolicyConflict(error)) setConflictError(error);
    } finally {
      finishOperation(lease);
    }
  }

  async function loadMoreHistory(retryFailedPage = false) {
    if (!adapter || historyLoading || (historyError !== null && !retryFailedPage)) return;
    const cursor = history.at(-1)?.version;
    if (cursor === undefined) return;
    const requestId = ++historySequence.current;
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const next = await adapter.listHistory(cursor);
      if (requestId !== historySequence.current) return;
      setHistory((currentRows) => {
        const existing = new Set(currentRows.map((entry) => entry.versionId));
        return [...currentRows, ...next.filter((entry) => !existing.has(entry.versionId))];
      });
      setHistoryHasMore(next.length >= 50);
    } catch (error) {
      if (requestId !== historySequence.current) return;
      setHistoryError(error);
    } finally {
      if (requestId === historySequence.current) setHistoryLoading(false);
    }
  }

  async function showVersion(versionId: string) {
    if (!adapter) return;
    const requestId = ++detailSequence.current;
    setSelectedVersionId(versionId);
    setSelectedVersion(null);
    setSelectedVersionLoading(true);
    setSelectedVersionError(null);
    try {
      const result = await adapter.getVersion(versionId);
      if (requestId === detailSequence.current) setSelectedVersion(result);
    } catch (error) {
      if (requestId === detailSequence.current) setSelectedVersionError(error);
    } finally {
      if (requestId === detailSequence.current) setSelectedVersionLoading(false);
    }
  }

  function reviewPublication() {
    if (!adapter || operationBusy || !draft || dirty || draftContentRef.current !== draft.content || draftNeedsReload) return;
    const invalid = validatePolicyContent(draft.content);
    setValidationError(invalid);
    if (invalid) return;
    setPublicationReview({
      draftRevision: draft.revision,
      draftContent: draft.content,
      activeVersionId: current?.versionId ?? null,
      activeVersion: current?.version ?? null,
    });
    setPublishError(null);
    setPublishDialogOpen(true);
  }

  function closePublicationReview() {
    if (publishing) return;
    setPublishDialogOpen(false);
    setPublicationReview(null);
    setPublishError(null);
  }

  async function publishDraft() {
    const reviewed = publicationReview;
    if (!adapter || !reviewed || operationBusy || !draft || draftNeedsReload) return;
    if (draft.revision !== reviewed.draftRevision || draft.content !== reviewed.draftContent ||
        draftContentRef.current !== reviewed.draftContent || (current?.versionId ?? null) !== reviewed.activeVersionId || dirty) {
      const staleReview = new PolicyError("The policy changed after this publication was reviewed.", "POLICY_REVIEW_STALE", 409);
      setPublishError(staleReview);
      setConflictError(staleReview);
      return;
    }
    const lease = beginOperation("publish", adapter);
    if (!lease) return;
    const requestId = ++workspaceSequence.current;
    historySequence.current += 1;
    setHistoryLoading(false);
    setHistoryError(null);
    detailSequence.current += 1;
    setSelectedVersionLoading(false);
    setPublishError(null);
    setConflictError(null);
    try {
      const published = await adapter.publish({
        expectedRevision: reviewed.draftRevision,
        expectedActiveVersionId: reviewed.activeVersionId,
        confirm: true,
      });
      setCurrent(published);
      setHistory((rows) => rows.some((row) => row.versionId === published.versionId) ? rows : [published, ...rows]);
      setPublishedSuccess(published.version);
      setPublishDialogOpen(false);
      setPublicationReview(null);
      setPublishError(null);
      setDraftNeedsReload(true);
      setPostPublishRefreshError(false);
      await readWorkspace(adapter, true, requestId, true);
    } catch (error) {
      setPublishError(error);
      if (isPolicyConflict(error)) setConflictError(error);
    } finally {
      finishOperation(lease);
    }
  }

  function retryWorkspace() {
    setWorkspaceAttempt((attempt) => attempt + 1);
  }

  function reloadAfterConflict() {
    if (dirty) setConfirmReloadOpen(true);
    else retryWorkspace();
  }

  function changeDraftContent(value: string) {
    if (operationGuard.current?.current() || publishDialogOpen) return;
    draftContentRef.current = value;
    setDraftContent(value);
    setValidationError(value.length > maximumPolicyLength
      ? `The complete policy bundle exceeds ${maximumPolicyLength.toLocaleString()} characters. Shorten the documents before saving.`
      : null);
    setSaveError(null);
    setSaveSuccess(false);
  }

  function discardDraftEdits() {
    if (operationBusy || publishDialogOpen || draftNeedsReload) return;
    const savedContent = draft?.content ?? emptyDraftContent;
    draftContentRef.current = savedContent;
    setDraftContent(savedContent);
    setValidationError(null);
    setSaveError(null);
    setSaveSuccess(false);
  }

  return <Shell>
    <PageHeader eyebrow="Owner settings" title="Policies" description="Manage the five customer-facing policies together." />

    {adapterError !== null && <Alert title="Policy management is unavailable" action={<Button variant="quiet" onClick={integration.retry}>Try again</Button>}>
      The policy workspace could not be initialized. No policy data is available in this build.
    </Alert>}
    {!providedAdapter && integration.isLoading && <LoadingSkeleton label="Connecting policy management" />}
    {providedAdapter && workspaceLoading && <LoadingSkeleton label="Loading policy management" />}
    {adapter && workspaceLoading && !providedAdapter && <LoadingSkeleton label="Loading policy management" />}
    {adapter && !workspaceLoading && workspaceError !== null && <Alert title="Policy data could not be loaded" action={<Button variant="quiet" disabled={operationBusy} onClick={retryWorkspace}>Try again</Button>}>
      {policyApiErrorMessage(workspaceError, "load")}
    </Alert>}

    {adapter && !workspaceLoading && workspaceError === null && <>
      {conflictError !== null && <Alert title="Policy changed in another session" action={<Button variant="quiet" disabled={operationBusy} onClick={reloadAfterConflict}>Load latest data</Button>}>
        {policyApiErrorMessage(conflictError, "save")}
        {dirty && <p className="mb-0 mt-2">Your unsaved text is preserved. Loading the latest draft will replace it.</p>}
      </Alert>}
      {publishedSuccess !== null && <Alert tone="success" title={`Version ${publishedSuccess} published`}>
        This version is now active for future checkouts. Existing orders keep the version they accepted.
      </Alert>}
      {postPublishRefreshError && <Alert title="Published, but the workspace needs refreshing" action={<Button variant="quiet" disabled={operationBusy} onClick={retryWorkspace}>Reload policy data</Button>}>
        Version {publishedSuccess ?? "published"} is active. The draft and history could not be refreshed, so editing and publishing are paused until the latest data loads.
      </Alert>}

      <section className="grid gap-5 border-y border-border py-6" aria-label="Policy collection editor">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {current ? <Badge tone="success">Published version {current.version}</Badge> : <Badge tone="warning">No published version</Badge>}
            <span className="text-caption text-text-muted">{draft ? `Draft revision ${draft.revision} · updated ${formatDate(draft.updatedAt)}` : "No saved draft"}</span>
          </div>
          {current && <span className="text-caption text-text-muted">Active since {formatDate(current.publishedAt)}</span>}
        </div>
        {!current && <Alert title="Checkout is unavailable until the first policy is published">Add the five approved documents, save the draft and review the complete collection before publishing.</Alert>}
        <form onSubmit={saveDraft} aria-label="Edit policy bundle draft" className="grid gap-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div role="group" aria-label="Policy document view" className="inline-flex border border-border">
              <Button type="button" variant={editorMode === "edit" ? "primary" : "quiet"} aria-pressed={editorMode === "edit"} disabled={operationBusy || publishDialogOpen} onClick={() => setEditorMode("edit")}>Edit</Button>
              <Button type="button" variant={editorMode === "preview" ? "primary" : "quiet"} aria-pressed={editorMode === "preview"} disabled={operationBusy || publishDialogOpen} onClick={() => setEditorMode("preview")}>Preview</Button>
            </div>
            <div className="flex flex-wrap gap-2 max-sm:w-full max-sm:flex-col">
              <Button type="submit" disabled={operationBusy || publishDialogOpen || !dirty || draftNeedsReload} aria-busy={saving}>{saving ? "Saving…" : draft ? "Save draft" : "Create draft"}</Button>
              {dirty && <Button type="button" variant="secondary" disabled={operationBusy || publishDialogOpen || draftNeedsReload} onClick={discardDraftEdits}>Discard edits</Button>}
              <Button variant="secondary" disabled={!draft || dirty || operationBusy || publishDialogOpen || draftNeedsReload || sameAsCurrent} onClick={reviewPublication}>Review and publish</Button>
            </div>
          </div>
          <PolicyBundleEditor
            content={draftContent}
            savedContent={draft?.content ?? null}
            savedLabel={draft ? "Draft saved" : "No saved draft"}
            selectedSlug={selectedPolicySlug}
            mode={editorMode}
            onChange={changeDraftContent}
            onSelectedSlugChange={setSelectedPolicySlug}
            disabled={operationBusy || publishDialogOpen || draftNeedsReload}
          />
          {editorMode === "preview" && !draft && <p className="m-0 text-caption text-text-muted" role="status">Previewing the new working draft. The active published version remains unchanged and is available in Published history.</p>}
          {editorMode === "edit" && !draft && current && <p className="m-0 text-caption text-text-muted">A new draft starts empty. The published policies stay unchanged.</p>}
          {editorMode === "preview" && dirty && <p className="m-0 text-caption text-warning" role="status">Preview includes unsaved changes. Save the draft to keep them for publication review.</p>}
          {validationError && <p className="m-0 text-caption text-warning" role="alert">{validationError}</p>}
          {dirty && <p className="m-0 text-caption text-warning" role="status">Save your changes before reviewing publication.</p>}
          {sameAsCurrent && <p className="m-0 text-caption text-text-muted">The saved draft matches the active version.</p>}
          {draftNeedsReload && <p className="m-0 text-caption text-warning">Reload the latest draft before making further changes.</p>}
          {saveError !== null && <Alert title="Draft could not be saved" action={<Button variant="quiet" disabled={operationBusy || publishDialogOpen} onClick={() => { setSaveError(null); void saveDraft(); }}>Try saving again</Button>}>
            {policyApiErrorMessage(saveError, "save")}
          </Alert>}
          {saveSuccess && <Alert tone="success" title="Draft saved">The saved draft is ready for review.</Alert>}
        </form>
        <p className="m-0 text-caption text-text-muted">The five policies publish together. New versions apply to future checkouts, while existing orders keep the version they accepted.</p>
      </section>

      <section className="border-t border-border pt-5" aria-labelledby="policy-history-heading">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 id="policy-history-heading" className="m-0 font-display text-body-lg font-normal">Published history</h2>
          </div>
          <Button variant="quiet" aria-expanded={historyOpen} aria-controls="policy-history-content" onClick={() => setHistoryOpen((open) => !open)}>{historyOpen ? "Hide history" : "View history"}</Button>
        </div>
        {historyOpen && <div id="policy-history-content">
        {history.length === 0 && <EmptyState title="No published versions yet">Published policies will appear here after a version is activated.</EmptyState>}
        {history.length > 0 && <DataTable caption="Published policy versions">
          <thead className="sr-only bg-surface-sunken text-caption text-text-muted md:not-sr-only md:table-header-group"><tr><th className="px-3 py-3 font-normal">Version</th><th className="px-3 py-3 font-normal">Published</th><th className="px-3 py-3 font-normal">Status</th><th className="px-3 py-3 text-right font-normal">Policy</th></tr></thead>
          <tbody>{history.map((version) => <tr key={version.versionId} className="block border-b border-border py-3 md:table-row md:py-0">
            <td data-label="Version" className="flex min-w-0 justify-between gap-3 py-1.5 before:eyebrow before:text-text-muted md:table-cell md:px-3 md:py-3 md:before:content-none"><span>Version {version.version}</span></td>
            <td data-label="Published" className="flex min-w-0 justify-between gap-3 py-1.5 before:eyebrow before:text-text-muted md:table-cell md:px-3 md:py-3 md:before:content-none"><span className="text-right md:text-left">{formatDate(version.publishedAt)}</span></td>
            <td data-label="Status" className="flex min-w-0 justify-between gap-3 py-1.5 before:eyebrow before:text-text-muted md:table-cell md:px-3 md:py-3 md:before:content-none">{current?.versionId === version.versionId ? <Badge tone="success">Active</Badge> : <Badge>Published</Badge>}</td>
            <td data-label="Policy" className="flex justify-end py-1.5 md:table-cell md:px-3 md:py-3 md:text-right"><Button variant="quiet" className="min-h-11 px-2" aria-label={`View published version ${version.version}`} onClick={() => void showVersion(version.versionId)}>View read-only version</Button></td>
          </tr>)}</tbody>
        </DataTable>}
        {historyError !== null && <Alert title="Published history could not be loaded" action={<Button variant="quiet" disabled={historyLoading || operationBusy} onClick={() => void loadMoreHistory(true)}>Try again</Button>}>
          {policyApiErrorMessage(historyError, "history")}
        </Alert>}
        {historyHasMore && <div className="flex justify-center py-5"><Button variant="secondary" disabled={historyLoading || historyError !== null || operationBusy} aria-busy={historyLoading} onClick={() => void loadMoreHistory()}>{historyLoading ? "Loading older versions…" : "Load older versions"}</Button></div>}
        {selectedVersionLoading && <LoadingSkeleton label="Loading published policy version" />}
        {selectedVersionError !== null && <Alert title="Published version could not be opened" action={<Button variant="quiet" onClick={() => { if (selectedVersionId) void showVersion(selectedVersionId); }}>Try again</Button>}>
          {policyApiErrorMessage(selectedVersionError, "history")}
        </Alert>}
        {selectedVersion && !selectedVersionLoading && <section className="mt-6 min-w-0 border border-border bg-surface-raised p-5 sm:p-7" aria-labelledby="historical-policy-heading">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
            <div><h3 id="historical-policy-heading" className="m-0 font-display text-title font-normal">Published version {selectedVersion.version}</h3><p className="mb-0 mt-1 text-caption text-text-muted">Published {formatDate(selectedVersion.publishedAt)} · Read only</p></div>
            <Button variant="quiet" onClick={() => { setSelectedVersion(null); setSelectedVersionId(null); setSelectedVersionError(null); }}>Close version</Button>
          </div>
          <PolicyBundlePreview content={selectedVersion.content} />
        </section>}
        </div>}
      </section>
    </>}

    <ConfirmationDialog
      open={publishDialogOpen}
      title={publicationReview?.activeVersionId === null ? "Publish the initial policy?" : "Publish this policy version?"}
      description={publicationReview?.activeVersionId === null
        ? "This exact saved draft becomes the first active Legal and Policies collection for future checkouts. Review all five documents before publishing; the published version cannot be edited or removed."
        : "This exact saved draft becomes the active Legal and Policies collection for future checkouts. Existing orders keep the exact version they accepted. The published version cannot be edited or removed."}
      confirmLabel={publicationReview?.activeVersionId === null ? "Publish initial policy" : "Publish version"}
      cancelLabel="Continue editing"
      pending={publishing}
      onCancel={closePublicationReview}
      onConfirm={() => void publishDraft()}
    >
      {publishError !== null && <div className="mt-4"><Alert title={isPolicyConflict(publishError) ? "Policy changed before publication" : "Publication failed"}>
        {policyApiErrorMessage(publishError, "publish")}
      </Alert></div>}
      {publicationReview && <p className="mt-4 border-t border-border pt-4 text-caption text-text-muted">Publishing reviewed draft revision {publicationReview.draftRevision}{publicationReview.activeVersion === null ? ". No policy is active yet." : ` against active version ${publicationReview.activeVersion}.`} The server will verify both preconditions again.</p>}
      {publicationReview && <div className="mt-4 max-h-52 overflow-y-auto border border-border bg-surface-raised p-4" aria-label="Policy bundle to publish"><PolicyBundlePreview content={publicationReview.draftContent} /></div>}
    </ConfirmationDialog>

    <ConfirmationDialog
      open={confirmReloadOpen}
      title="Load the latest saved policy?"
      description="This replaces the unsaved text in the editor with the latest draft from the server. Your typed changes will be discarded."
      confirmLabel="Load latest draft"
      cancelLabel="Keep my text"
      onCancel={() => setConfirmReloadOpen(false)}
      onConfirm={() => { setConfirmReloadOpen(false); retryWorkspace(); }}
    />
  </Shell>;
}

function validatePolicyContent(content: string): string | null {
  const bundleError = validatePolicyBundleDraft(content);
  if (bundleError) return bundleError;
  if (content.length > maximumPolicyLength) return `Keep the policy text within ${maximumPolicyLength.toLocaleString()} characters.`;
  if (content.includes("\0")) return "Remove unsupported null characters from the policy text.";
  return null;
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(date) : "Date unavailable";
}
