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
import { createEmptyPolicyBundle, serializePolicyBundleDraft, validatePolicyBundleDraft } from "./bundle";
import { usePolicyAdapter } from "./use-policy-adapter";
import type { PolicyAdapter, PolicyDraft, PublishedPolicy } from "./types";

const maximumPolicyLength = 100_000;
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
  const [current, setCurrent] = useState<PublishedPolicy | null>(null);
  const [savedPreview, setSavedPreview] = useState<PolicyDraft | null>(null);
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
      setSavedPreview(nextPreview);
      if (replaceEditor) {
        const content = nextDraft?.content ?? serializePolicyBundleDraft(createEmptyPolicyBundle());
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
  const dirty = draftContent !== (draft?.content ?? "");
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
      setSavedPreview(saved);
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

  return <Shell>
    <PageHeader eyebrow="Owner settings" title="Policies" description={current
      ? "Review the active five-document collection, edit a draft and publish future changes."
      : "Set up, review and publish the first customer-facing policy collection."} />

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

      <section className="grid gap-8 py-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(18rem,0.9fr)]" aria-label="Policy editor and preview">
        <div className="min-w-0">
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3 border-b border-border pb-3">
            <div>
              <h2 className="m-0 font-display text-title font-normal">Draft</h2>
              <p className="mb-0 mt-1 text-caption text-text-muted">{draft ? `Revision ${draft.revision} · saved ${formatDate(draft.updatedAt)}` : "No draft saved yet. Saving creates the first revision."}</p>
            </div>
            {draft && <Badge tone="neutral">Revision {draft.revision}</Badge>}
          </div>

          <form onSubmit={saveDraft} aria-label="Edit policy bundle draft">
            <PolicyBundleEditor content={draftContent} onChange={changeDraftContent} disabled={operationBusy || publishDialogOpen || draftNeedsReload} />
            {validationError && <p className="mt-3 text-caption text-warning" role="alert">{validationError}</p>}
            <p className="mt-1 text-right text-caption text-text-muted" aria-live="polite">{draftContent.length.toLocaleString()} / {maximumPolicyLength.toLocaleString()} characters</p>
            {!draft && <p className="mt-2 text-caption text-text-muted">The current published version is not copied into a new draft. Enter the exact approved text for each of the five documents.</p>}
            <div className="mt-4 flex flex-wrap items-center gap-3 max-sm:flex-col max-sm:items-stretch">
              <Button type="submit" disabled={operationBusy || publishDialogOpen || !dirty || draftNeedsReload} aria-busy={saving}>
                {saving ? "Saving…" : draft ? "Save draft" : "Create draft"}
              </Button>
              <Button variant="secondary" disabled={!dirty || operationBusy || publishDialogOpen || draftNeedsReload} onClick={() => { const content = draft?.content ?? serializePolicyBundleDraft(createEmptyPolicyBundle()); draftContentRef.current = content; setDraftContent(content); setValidationError(null); setSaveError(null); setConflictError(null); }}>
                Discard edits
              </Button>
            </div>
          </form>
          {saveError !== null && <Alert title="Draft could not be saved" action={<Button variant="quiet" disabled={operationBusy || publishDialogOpen} onClick={() => { setSaveError(null); void saveDraft(); }}>Try saving again</Button>}>
            {policyApiErrorMessage(saveError, "save")}
          </Alert>}
          {saveSuccess && <Alert tone="success" title="Draft saved">Revision {draft?.revision} is saved and ready to preview.</Alert>}

          <div className="mt-8 border-t border-border pt-6">
            <h2 className="mb-3 mt-0 font-display text-title font-normal">Active published version</h2>
            {current ? <div className="flex flex-wrap items-center gap-3">
              <Badge tone="success">Version {current.version} · Active</Badge>
              <span className="text-caption text-text-muted">Published {formatDate(current.publishedAt)}</span>
            </div> : <Alert title="Set up your first policy">
              Add the complete, owner-approved five-document bundle. Save it as a draft, inspect the full preview, then review and publish the initial version. Checkout stays unavailable until a policy is active.
            </Alert>}
            <p className="mt-3 text-caption text-text-muted">New versions apply to future checkouts. Previously placed orders retain their accepted policy snapshot.</p>
          </div>

          <section className="mt-8 border-t border-border pt-6" aria-labelledby="publish-heading">
            <h2 id="publish-heading" className="mb-2 mt-0 font-display text-title font-normal">Publish</h2>
            <p className="text-body text-text-muted">{current
              ? "Publishing creates a new immutable version after confirming the saved draft and active version are still current."
              : "Publishing the reviewed draft creates and activates your first immutable policy version."}</p>
            {dirty && <p className="text-caption text-warning">Save your edits before publishing.</p>}
            {sameAsCurrent && <p className="text-caption text-text-muted">The saved draft matches the active version, so there is nothing new to publish.</p>}
            {draftNeedsReload && <p className="text-caption text-warning">Reload the updated draft revision before making further changes.</p>}
            <Button disabled={!draft || dirty || operationBusy || publishDialogOpen || draftNeedsReload || sameAsCurrent} onClick={reviewPublication}>
              Review publication
            </Button>
          </section>
        </div>

        <section className="min-w-0 border-t border-border pt-6 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0" aria-labelledby="policy-preview-heading">
          <div className="mb-4 border-b border-border pb-3">
            <h2 id="policy-preview-heading" className="m-0 font-display text-title font-normal">Saved draft preview</h2>
            <p className="mb-0 mt-1 text-caption text-text-muted">This safe preview reflects the complete saved bundle. Raw HTML is displayed as text.</p>
          </div>
          {dirty && <p className="mb-4 text-caption text-warning" role="status">The editor has unsaved changes. Save them to update this preview.</p>}
          {draftNeedsReload && <p className="mb-4 text-caption text-warning" role="status">Preview is paused until the post-publication draft revision is refreshed.</p>}
          {savedPreview ? <div className="max-h-[44rem] overflow-y-auto border border-border bg-surface-raised p-5 sm:p-7" aria-label="Saved policy preview">
            <p className="mb-5 border-b border-border pb-3 eyebrow text-text-muted">Legal and Policies · Draft revision {savedPreview.revision}</p>
            <PolicyBundlePreview content={savedPreview.content} />
          </div> : <EmptyState title="No saved draft preview">Save policy text to see it formatted here before publishing.</EmptyState>}
        </section>
      </section>

      <section className="border-t border-border pt-8" aria-labelledby="policy-history-heading">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 id="policy-history-heading" className="m-0 font-display text-title font-normal">Published version history</h2>
            <p className="mb-0 mt-1 text-caption text-text-muted">Published versions are immutable and remain available for order records.</p>
          </div>
        </div>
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
