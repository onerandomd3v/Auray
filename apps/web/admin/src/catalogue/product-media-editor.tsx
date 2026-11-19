"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ImagePlus, LoaderCircle, RotateCcw, Trash2 } from "lucide-react";
import Image from "next/image";
import type { CatalogueAdapter } from "./adapter";
import { CatalogueError, userMessage } from "./errors";
import { validateProductImage } from "./media-validation";
import { SubmissionLock } from "./form-save";
import type { ProductMedia } from "./types";
import { Button, IconButton } from "../components/button";
import { ConfirmationDialog } from "../components/confirmation-dialog";
import { Feedback, LoadingState } from "../components/feedback";

type UploadDraft = {
  id: number;
  file: File;
  previewUrl: string;
  altText: string;
  altError: string;
  status: "ready" | "uploading" | "failed";
  error: string;
  cleanupRequired: boolean;
  recoveryMediaIds: string[];
};

const maximumAltTextLength = 500;

function mediaMessage(error: unknown): string {
  if (error instanceof CatalogueError && error.code === "ADMIN_INTEGRATION_UNAVAILABLE") {
    return "Secure product image management is unavailable until the media storage service is connected.";
  }
  return userMessage(error);
}

export function ProductMediaEditor({ adapter, productId, isMock }: { adapter: CatalogueAdapter; productId: string; isMock: boolean }) {
  const [media, setMedia] = useState<ProductMedia[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [selectionErrors, setSelectionErrors] = useState<string[]>([]);
  const [uploads, setUploads] = useState<UploadDraft[]>([]);
  const [altDrafts, setAltDrafts] = useState<Record<string, string>>({});
  const [altErrors, setAltErrors] = useState<Record<string, string>>({});
  const [mediaError, setMediaError] = useState("");
  const [notice, setNotice] = useState("");
  const [uploadingId, setUploadingId] = useState<number | null>(null);
  const [savingAltId, setSavingAltId] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<ProductMedia | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const requestId = useRef(0);
  const mutationVersion = useRef(0);
  const nextUploadId = useRef(0);
  const uploadLock = useRef(new SubmissionLock());
  const altLock = useRef(new SubmissionLock());
  const galleryLock = useRef(new SubmissionLock());
  const previewUrls = useRef(new Set<string>());

  const releaseUrl = useCallback((url: string) => {
    if (!url.startsWith("blob:")) return;
    URL.revokeObjectURL(url);
    previewUrls.current.delete(url);
  }, []);

  const load = useCallback(async () => {
    const currentRequest = ++requestId.current;
    const startingMutationVersion = mutationVersion.current;
    setLoading(true);
    setLoadError("");
    setMediaError("");
    try {
      const result = await adapter.listProductMedia(productId);
      if (currentRequest !== requestId.current || startingMutationVersion !== mutationVersion.current) return;
      setMedia([...result].sort((a, b) => a.position - b.position));
      setUploads((current) => current.map((upload) => upload.cleanupRequired
        ? { ...upload, cleanupRequired: result.some((item) => item.storageState !== "ready" && !upload.recoveryMediaIds.includes(item.id)) }
        : upload));
    } catch (error) {
      if (currentRequest === requestId.current && startingMutationVersion === mutationVersion.current) setLoadError(mediaMessage(error));
    } finally {
      if (currentRequest === requestId.current) setLoading(false);
    }
  }, [adapter, productId]);

  useEffect(() => {
    void load();
    return () => {
      requestId.current += 1;
      for (const url of previewUrls.current) URL.revokeObjectURL(url);
      previewUrls.current.clear();
    };
  }, [load]);

  function chooseFiles(files: FileList | null) {
    if (!files?.length) return;
    const nextUploads: UploadDraft[] = [];
    const errors: string[] = [];
    for (const file of Array.from(files)) {
      const error = validateProductImage(file);
      if (error) {
        errors.push(`${file.name}: ${error}`);
        continue;
      }
      const previewUrl = URL.createObjectURL(file);
      previewUrls.current.add(previewUrl);
      nextUploads.push({ id: ++nextUploadId.current, file, previewUrl, altText: "", altError: "", status: "ready", error: "", cleanupRequired: false, recoveryMediaIds: [] });
    }
    setUploads((current) => [...current, ...nextUploads]);
    setSelectionErrors(errors);
    setMediaError("");
    setNotice("");
    if (inputRef.current) inputRef.current.value = "";
  }

  function updateUpload(id: number, update: Partial<UploadDraft>) {
    setUploads((current) => current.map((item) => item.id === id ? { ...item, ...update } : item));
  }

  function discardUpload(upload: UploadDraft) {
    if (uploadingId === upload.id) return;
    setUploads((current) => current.filter((item) => item.id !== upload.id));
    releaseUrl(upload.previewUrl);
  }

  async function uploadFile(upload: UploadDraft) {
    const altText = upload.altText.trim();
    if (!altText) {
      updateUpload(upload.id, { altError: "Describe the garment shown in this image." });
      return;
    }
    if (altText.length > maximumAltTextLength) {
      updateUpload(upload.id, { altError: `Keep alternative text to ${maximumAltTextLength} characters or fewer.` });
      return;
    }
    if (!uploadLock.current.tryAcquire()) return;
    if (!galleryLock.current.tryAcquire()) {
      uploadLock.current.release();
      return;
    }
    const existingMediaIds = new Set(media.map((item) => item.id));
    mutationVersion.current += 1;
    setUploadingId(upload.id);
    setNotice("");
    setMediaError("");
    updateUpload(upload.id, { status: "uploading", error: "", altError: "" });
    try {
      const saved = await adapter.uploadProductMedia(productId, upload.file, altText);
      mutationVersion.current += 1;
      setMedia((current) => [...current, saved].sort((a, b) => a.position - b.position));
      setUploads((current) => current.filter((item) => item.id !== upload.id));
      if (saved.url !== upload.previewUrl) releaseUrl(upload.previewUrl);
      setNotice("Image uploaded.");
    } catch (error) {
      updateUpload(upload.id, { status: "failed", error: mediaMessage(error), cleanupRequired: true, recoveryMediaIds: [...existingMediaIds] });
      await load();
    } finally {
      uploadLock.current.release();
      galleryLock.current.release();
      setUploadingId(null);
    }
  }

  async function saveAltText(item: ProductMedia) {
    const submittedText = altDrafts[item.id] ?? item.altText;
    const altText = submittedText.trim();
    if (!altText) {
      setAltErrors((current) => ({ ...current, [item.id]: "Describe the garment shown in this image." }));
      return;
    }
    if (altText.length > maximumAltTextLength) {
      setAltErrors((current) => ({ ...current, [item.id]: `Keep alternative text to ${maximumAltTextLength} characters or fewer.` }));
      return;
    }
    if (!altLock.current.tryAcquire()) return;
    mutationVersion.current += 1;
    setSavingAltId(item.id);
    setMediaError("");
    setNotice("");
    try {
      const saved = await adapter.updateProductMedia(item.id, { altText });
      mutationVersion.current += 1;
      setMedia((current) => current.map((row) => row.id === item.id ? { ...saved, url: row.url } : row));
      setAltDrafts((current) => {
        if (current[item.id] !== submittedText) return current;
        const next = { ...current }; delete next[item.id]; return next;
      });
      setAltErrors((current) => { const next = { ...current }; delete next[item.id]; return next; });
      setNotice("Alternative text saved.");
    } catch (error) {
      setMediaError(mediaMessage(error));
    } finally {
      altLock.current.release();
      setSavingAltId(null);
    }
  }

  async function move(item: ProductMedia, direction: -1 | 1) {
    if (!isMock || !galleryLock.current.tryAcquire()) return;
    const index = media.findIndex((row) => row.id === item.id);
    const targetIndex = index + direction;
    if (index < 0 || targetIndex < 0 || targetIndex >= media.length) {
      galleryLock.current.release();
      return;
    }
    mutationVersion.current += 1;
    setMoving(true);
    setMediaError("");
    setNotice("");
    const next = [...media];
    [next[index], next[targetIndex]] = [next[targetIndex]!, next[index]!];
    try {
      const reordered = await Promise.all(next.map((row, position) => adapter.updateProductMedia(row.id, { position })));
      mutationVersion.current += 1;
      const savedById = new Map(reordered.map((row) => [row.id, row]));
      setMedia(next.map((row, position) => ({ ...savedById.get(row.id)!, url: row.url, position })));
      setNotice("Image order saved.");
    } catch (error) {
      setMediaError(mediaMessage(error));
      await load();
    } finally {
      galleryLock.current.release();
      setMoving(false);
    }
  }

  async function remove() {
    if (!pendingDelete || !galleryLock.current.tryAcquire()) return;
    mutationVersion.current += 1;
    setDeleting(true);
    setMediaError("");
    setDeleteError("");
    setNotice("");
    try {
      await adapter.deleteProductMedia(pendingDelete.id);
      mutationVersion.current += 1;
      setMedia((current) => current.filter((item) => item.id !== pendingDelete.id).map((item, position) => ({ ...item, position })));
      if (pendingDelete.storageState !== "ready") setUploads((current) => current.map((upload) => ({ ...upload, cleanupRequired: false, recoveryMediaIds: [] })));
      setPendingDelete(null);
      setNotice("Image removed.");
    } catch (error) {
      setDeleteError(mediaMessage(error));
    } finally {
      galleryLock.current.release();
      setDeleting(false);
    }
  }

  return <div className="grid min-w-0 gap-5">
    <p className="m-0 text-small text-text-muted">Use JPEG, PNG or WebP images up to 10 MB. Alternative text should describe the garment.</p>
    {loadError && <Feedback title="Product images could not be loaded" action={<Button type="button" variant="quiet" onClick={() => void load()}>Try again</Button>}>{loadError}</Feedback>}
    {mediaError && <Feedback title="Image changes could not be saved" action={<Button type="button" variant="quiet" onClick={() => void load()}>Refresh images</Button>}>{mediaError}</Feedback>}
    {selectionErrors.length > 0 && <Feedback title="Some files were not added"><ul className="m-0 list-disc pl-5">{selectionErrors.map((error) => <li key={error}>{error}</li>)}</ul></Feedback>}
    {notice && <Feedback tone="success" title="Image updated">{notice}</Feedback>}
    <div>
      <label htmlFor={`product-images-${productId}`} className="inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 border border-border-strong bg-surface-raised px-4 py-2 text-small text-text hover:bg-surface-sunken focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-text">
        <ImagePlus aria-hidden="true" size={16} /> Choose images
        <input
          ref={inputRef}
          id={`product-images-${productId}`}
          className="sr-only"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          aria-describedby={`product-images-hint-${productId}`}
          onChange={(event) => chooseFiles(event.currentTarget.files)}
        />
      </label>
      <span id={`product-images-hint-${productId}`} className="sr-only">JPEG, PNG or WebP, up to 10 MB each.</span>
    </div>

    {loading ? <LoadingState label="Loading product images" /> : !loadError && media.length === 0 && uploads.length === 0 ? <div className="grid justify-items-start gap-2 border-y border-border py-8" aria-live="polite">
      <h3 className="m-0 font-display text-title font-normal">No product images yet</h3>
      <p className="m-0 text-small text-text-muted">Choose clear product photography on a quiet background. Images appear here after upload completes.</p>
    </div> : null}

    {uploads.length > 0 && <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3" aria-label="Images ready to upload">
      {uploads.map((upload) => <article key={upload.id} className="min-w-0 border border-border p-3">
        <Image className="aspect-[4/5] w-full bg-surface-sunken object-cover" src={upload.previewUrl} alt="" width={1000} height={1250} unoptimized />
        <p className="mt-3 mb-2 break-words text-caption text-text-muted">{upload.file.name}</p>
        <label className="grid min-w-0 gap-1 text-caption text-text" htmlFor={`upload-alt-${upload.id}`}>Alternative text <span className="text-text-muted">Required</span></label>
        <input
          id={`upload-alt-${upload.id}`}
          className="mt-1 min-h-12 w-full min-w-0 border border-border-strong bg-surface-raised px-3 py-2 text-body-lg text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text aria-[invalid=true]:border-danger"
          value={upload.altText}
          disabled={uploadingId === upload.id}
          maxLength={maximumAltTextLength}
          aria-invalid={Boolean(upload.altError)}
          aria-describedby={upload.altError ? `upload-alt-error-${upload.id}` : undefined}
          onChange={(event) => updateUpload(upload.id, { altText: event.target.value, altError: "" })}
        />
        {upload.altError && <p id={`upload-alt-error-${upload.id}`} className="mt-1 text-caption text-danger" role="alert">{upload.altError}</p>}
        {upload.error && <Feedback title="Upload failed">{upload.error}{upload.cleanupRequired && <p className="mb-0">Remove the incomplete image below before retrying this file. <button type="button" className="underline" onClick={() => void load()}>Refresh images</button></p>}</Feedback>}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button type="button" disabled={uploadingId !== null || moving || deleting || upload.cleanupRequired} onClick={() => void uploadFile(upload)}>
            {uploadingId === upload.id && <LoaderCircle aria-hidden="true" className="animate-spin" size={16} />}
            {uploadingId === upload.id ? "Uploading…" : upload.status === "failed" ? <><RotateCcw aria-hidden="true" size={15} />Try again</> : "Upload image"}
          </Button>
          <Button type="button" variant="quiet" disabled={uploadingId === upload.id} onClick={() => discardUpload(upload)}>Remove file</Button>
        </div>
      </article>)}
    </div>}

    {!loading && media.length > 0 && <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3" aria-label="Product image gallery">
      {media.map((item, index) => {
        const altText = altDrafts[item.id] ?? item.altText;
        const altDirty = altText !== item.altText;
        const busy = savingAltId !== null || uploadingId !== null || moving || deleting;
        return <article key={item.id} className="min-w-0 border border-border p-3">
          {item.storageState === "uploading" || item.storageState === "deleting"
            ? <div className="grid aspect-[4/5] place-content-center bg-surface-sunken p-4 text-center text-small text-text-muted" role="status">{item.storageState === "uploading" ? "Upload is incomplete. Remove this item to retry safely." : "Image removal is pending. Use Remove image to retry."}</div>
            : <Image className="aspect-[4/5] w-full bg-surface-sunken object-cover" src={item.url} alt={item.altText} width={1000} height={1250} unoptimized />}
          <label className="mt-3 grid min-w-0 gap-1 text-caption text-text" htmlFor={`media-alt-${item.id}`}>Alternative text</label>
          <input
            id={`media-alt-${item.id}`}
            className="min-h-12 w-full min-w-0 border border-border-strong bg-surface-raised px-3 py-2 text-body-lg text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text aria-[invalid=true]:border-danger"
            value={altText}
            maxLength={maximumAltTextLength}
            aria-invalid={Boolean(altErrors[item.id])}
            aria-describedby={altErrors[item.id] ? `media-alt-error-${item.id}` : undefined}
            onChange={(event) => {
              setAltDrafts((current) => ({ ...current, [item.id]: event.target.value }));
              setAltErrors((current) => { const next = { ...current }; delete next[item.id]; return next; });
            }}
          />
          {altErrors[item.id] && <p id={`media-alt-error-${item.id}`} className="mt-1 text-caption text-danger" role="alert">{altErrors[item.id]}</p>}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button type="button" variant="secondary" disabled={!altDirty || busy} onClick={() => void saveAltText(item)}>{savingAltId === item.id ? "Saving…" : "Save text"}</Button>
            {altDirty && <Button type="button" variant="quiet" disabled={busy} onClick={() => setAltDrafts((current) => { const next = { ...current }; delete next[item.id]; return next; })}>Cancel</Button>}
            {isMock && <>
              <IconButton label="Move image up" disabled={index === 0 || busy} onClick={() => void move(item, -1)}><ArrowUp aria-hidden="true" size={16} /></IconButton>
              <IconButton label="Move image down" disabled={index === media.length - 1 || busy} onClick={() => void move(item, 1)}><ArrowDown aria-hidden="true" size={16} /></IconButton>
            </>}
            <IconButton label="Remove image" disabled={busy} onClick={() => { setDeleteError(""); setPendingDelete(item); }}><Trash2 aria-hidden="true" size={16} /></IconButton>
          </div>
          <p className="sr-only" aria-live="polite">Image {index + 1} of {media.length}</p>
        </article>;
      })}
    </div>}

    {uploads.length > 0 && <p className="sr-only" role="status">{uploads.length} image {uploads.length === 1 ? "file is" : "files are"} ready for upload.</p>}
    <ConfirmationDialog
      open={pendingDelete !== null}
      title="Remove this product image?"
      description="The image will be removed from this product gallery."
      confirmLabel="Remove image"
      tone="danger"
      pending={deleting}
      onCancel={() => setPendingDelete(null)}
      onConfirm={() => void remove()}
    >
      {deleteError && <Feedback title="Image could not be removed">{deleteError}</Feedback>}
    </ConfirmationDialog>
  </div>;
}
