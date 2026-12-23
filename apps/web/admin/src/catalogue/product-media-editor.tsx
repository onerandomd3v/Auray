"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";
import { ImagePlus, LoaderCircle, RotateCcw, Trash2 } from "lucide-react";
import Image from "next/image";
import type { CatalogueAdapter } from "./adapter";
import { cropProductImage, productImageCropOffsetLimits } from "./crop-product-image";
import { CatalogueError, userMessage } from "./errors";
import { validateProductImage } from "./media-validation";
import { SubmissionLock } from "./form-save";
import type { ProductMedia } from "./types";
import { Button, IconButton } from "../components/button";
import { ConfirmationDialog } from "../components/confirmation-dialog";
import { Dialog } from "../components/dialog";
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

type CropSource = { id: number; file: File; previewUrl: string };

const maximumAltTextLength = 500;

function clampNormalizedCropOffset(value: number): number {
  return Math.max(-1, Math.min(1, value));
}

function mediaMessage(error: unknown): string {
  if (error instanceof CatalogueError && error.code === "ADMIN_INTEGRATION_UNAVAILABLE") {
    return "Secure product image management is unavailable until the media storage service is connected.";
  }
  return userMessage(error);
}

export function ProductMediaEditor({ adapter, productId, processImage = cropProductImage, onDirtyChange }: {
  adapter: CatalogueAdapter;
  productId: string;
  processImage?: typeof cropProductImage;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [media, setMedia] = useState<ProductMedia[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [selectionErrors, setSelectionErrors] = useState<string[]>([]);
  const [uploads, setUploads] = useState<UploadDraft[]>([]);
  const [cropQueue, setCropQueue] = useState<CropSource[]>([]);
  const [cropAltText, setCropAltText] = useState("");
  const [cropAltError, setCropAltError] = useState("");
  const [cropError, setCropError] = useState("");
  const [cropZoom, setCropZoom] = useState(1);
  const [cropX, setCropX] = useState(0);
  const [cropY, setCropY] = useState(0);
  const [cropImageSize, setCropImageSize] = useState<{ width: number; height: number } | null>(null);
  const [cropBusy, setCropBusy] = useState(false);
  const [altDrafts, setAltDrafts] = useState<Record<string, string>>({});
  const [altErrors, setAltErrors] = useState<Record<string, string>>({});
  const [mediaError, setMediaError] = useState("");
  const [notice, setNotice] = useState("");
  const [uploadingId, setUploadingId] = useState<number | null>(null);
  const [savingAltId, setSavingAltId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ProductMedia | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const cropPreviewRef = useRef<HTMLDivElement>(null);
  const requestId = useRef(0);
  const refreshInFlight = useRef(false);
  const mutationVersion = useRef(0);
  const nextUploadId = useRef(0);
  const uploadLock = useRef(new SubmissionLock());
  const altLock = useRef(new SubmissionLock());
  const galleryLock = useRef(new SubmissionLock());
  const cropLock = useRef(false);
  const cropDrag = useRef<{ x: number; y: number; offsetX: number; offsetY: number } | null>(null);
  const previewUrls = useRef(new Set<string>());
  const cropSource = cropQueue[0] ?? null;
  const hasPendingChanges = uploads.length > 0 || cropQueue.length > 0 || Object.entries(altDrafts).some(([id, value]) => {
    const current = media.find((item) => item.id === id);
    return current !== undefined && current.altText !== value;
  });

  useEffect(() => { onDirtyChange?.(hasPendingChanges || cropBusy || uploadingId !== null || savingAltId !== null); }, [hasPendingChanges, cropBusy, uploadingId, savingAltId, onDirtyChange]);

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

  const refreshGallery = useCallback(async () => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    const currentRequest = requestId.current;
    const startingMutationVersion = mutationVersion.current;
    try {
      const result = await adapter.listProductMedia(productId);
      if (currentRequest !== requestId.current || startingMutationVersion !== mutationVersion.current) return;
      setMedia([...result].sort((a, b) => a.position - b.position));
      setUploads((current) => current.map((upload) => upload.cleanupRequired
        ? { ...upload, cleanupRequired: result.some((item) => item.storageState !== "ready" && !upload.recoveryMediaIds.includes(item.id)) }
        : upload));
    } catch {
      // Keep the last known gallery state when a background refresh is unavailable.
    } finally {
      refreshInFlight.current = false;
    }
  }, [adapter, productId]);

  const hasActiveMediaUploads = media.some((item) => item.storageState === "uploading" && item.uploadActive !== false);

  useEffect(() => {
    if (!hasActiveMediaUploads) return;
    const refresh = () => { void refreshGallery(); };
    const interval = window.setInterval(refresh, 2_000);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
    };
  }, [hasActiveMediaUploads, refreshGallery]);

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
    const nextFiles: CropSource[] = [];
    const errors: string[] = [];
    for (const file of Array.from(files)) {
      const error = validateProductImage(file);
      if (error) {
        errors.push(`${file.name}: ${error}`);
        continue;
      }
      const previewUrl = URL.createObjectURL(file);
      previewUrls.current.add(previewUrl);
      nextFiles.push({ id: ++nextUploadId.current, file, previewUrl });
    }
    setCropQueue((current) => [...current, ...nextFiles]);
    setSelectionErrors(errors);
    setMediaError("");
    setNotice("");
    if (inputRef.current) inputRef.current.value = "";
  }

  function updateUpload(id: number, update: Partial<UploadDraft>) {
    setUploads((current) => current.map((item) => item.id === id ? { ...item, ...update } : item));
  }

  function resetCropControls() {
    setCropAltText("");
    setCropAltError("");
    setCropError("");
    setCropZoom(1);
    setCropX(0);
    setCropY(0);
    setCropImageSize(null);
  }

  function cancelCrop() {
    if (cropBusy) return;
    for (const source of cropQueue) releaseUrl(source.previewUrl);
    setCropQueue([]);
    resetCropControls();
  }

  function cropOffsetLimits(zoom = cropZoom) {
    const bounds = cropPreviewRef.current?.getBoundingClientRect();
    if (!cropImageSize || !bounds || bounds.width < 1 || bounds.height < 1) return { x: 0, y: 0 };
    return productImageCropOffsetLimits(cropImageSize.width, cropImageSize.height, zoom, bounds.width, bounds.height);
  }

  function setCropPosition(axis: "x" | "y", value: number) {
    const offset = Math.max(-100, Math.min(100, value)) / 100;
    if (axis === "x") setCropX(offset);
    else setCropY(offset);
  }

  function beginCropDrag(event: PointerEvent<HTMLDivElement>) {
    if (cropBusy) return;
    cropDrag.current = { x: event.clientX, y: event.clientY, offsetX: cropX, offsetY: cropY };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function moveCropDrag(event: PointerEvent<HTMLDivElement>) {
    const start = cropDrag.current;
    if (!start || cropBusy) return;
    const limits = cropOffsetLimits();
    const nextX = clampNormalizedCropOffset(start.offsetX + (limits.x ? (event.clientX - start.x) / limits.x : 0));
    const nextY = clampNormalizedCropOffset(start.offsetY + (limits.y ? (event.clientY - start.y) / limits.y : 0));
    setCropX(nextX);
    setCropY(nextY);
  }

  function endCropDrag() {
    cropDrag.current = null;
  }

  function changeCropZoom(value: number) {
    setCropZoom(value);
  }

  function discardUpload(upload: UploadDraft) {
    if (uploadingId === upload.id) return;
    setUploads((current) => current.filter((item) => item.id !== upload.id));
    releaseUrl(upload.previewUrl);
  }

  async function uploadFile(upload: UploadDraft): Promise<boolean> {
    const altText = upload.altText.trim();
    if (!altText) {
      updateUpload(upload.id, { altError: "Describe the garment shown in this image." });
      return false;
    }
    if (altText.length > maximumAltTextLength) {
      updateUpload(upload.id, { altError: `Keep alternative text to ${maximumAltTextLength} characters or fewer.` });
      return false;
    }
    if (!uploadLock.current.tryAcquire()) return false;
    if (!galleryLock.current.tryAcquire()) {
      uploadLock.current.release();
      return false;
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
      setMedia((current) => [...current.filter((item) => item.id !== saved.id), { ...saved, storageState: "ready" as const }].sort((a, b) => a.position - b.position));
      setUploads((current) => current.filter((item) => item.id !== upload.id));
      if (saved.url !== upload.previewUrl) releaseUrl(upload.previewUrl);
      setNotice("Image uploaded.");
      return true;
    } catch (error) {
      updateUpload(upload.id, { status: "failed", error: mediaMessage(error), cleanupRequired: true, recoveryMediaIds: [...existingMediaIds] });
      await load();
      return false;
    } finally {
      uploadLock.current.release();
      galleryLock.current.release();
      setUploadingId(null);
    }
  }

  async function cropAndUpload() {
    if (!cropSource || cropLock.current) return;
    const altText = cropAltText.trim();
    if (!altText) {
      setCropAltError("Describe the garment shown in this image.");
      return;
    }
    if (altText.length > maximumAltTextLength) {
      setCropAltError(`Keep alternative text to ${maximumAltTextLength} characters or fewer.`);
      return;
    }
    cropLock.current = true;
    setCropBusy(true);
    setCropError("");
    setCropAltError("");
    setMediaError("");
    setNotice("");
    try {
      const file = await processImage(cropSource.file, { zoom: cropZoom, offsetX: cropX, offsetY: cropY });
      const previewUrl = URL.createObjectURL(file);
      previewUrls.current.add(previewUrl);
      const upload: UploadDraft = {
        id: ++nextUploadId.current,
        file,
        previewUrl,
        altText,
        altError: "",
        status: "ready",
        error: "",
        cleanupRequired: false,
        recoveryMediaIds: [],
      };
      setUploads((current) => [...current, upload]);
      await uploadFile(upload);
      releaseUrl(cropSource.previewUrl);
      setCropQueue((current) => current.slice(1));
      resetCropControls();
    } catch (error) {
      setCropError(error instanceof Error ? error.message : "The image could not be cropped. Try again.");
    } finally {
      cropLock.current = false;
      setCropBusy(false);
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
      setMedia((current) => current.map((row) => row.id === item.id ? { ...saved, storageState: "ready" as const, url: row.url } : row));
      setAltDrafts((current) => {
        if (current[item.id] !== submittedText) return current;
        const next = { ...current }; delete next[item.id]; return next;
      });
      setAltErrors((current) => { const next = { ...current }; delete next[item.id]; return next; });
      setNotice("Image description saved.");
    } catch (error) {
      setMediaError(mediaMessage(error));
    } finally {
      altLock.current.release();
      setSavingAltId(null);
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
      setAltDrafts((current) => { const next = { ...current }; delete next[pendingDelete.id]; return next; });
      setAltErrors((current) => { const next = { ...current }; delete next[pendingDelete.id]; return next; });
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

  const cropLimits = cropOffsetLimits();
  const cropOffsetXPercent = cropLimits.x ? Math.round(cropX * 100) : 0;
  const cropOffsetYPercent = cropLimits.y ? Math.round(cropY * 100) : 0;

  return <div className="grid min-w-0 gap-5">
    <p className="m-0 text-small text-text-muted">JPEG, PNG or WebP, up to 10 MB per image. Add a short image description for each photo.</p>
    {loadError && <Feedback title="Product images could not be loaded" action={<Button type="button" variant="quiet" onClick={() => void load()}>Try again</Button>}>{loadError}</Feedback>}
    {mediaError && <Feedback title="Image changes could not be saved" action={<Button type="button" variant="quiet" onClick={() => void load()}>Refresh images</Button>}>{mediaError}</Feedback>}
    {selectionErrors.length > 0 && <Feedback title="Some files were not added"><ul className="m-0 list-disc pl-5">{selectionErrors.map((error) => <li key={error}>{error}</li>)}</ul></Feedback>}
    {notice && <Feedback tone="success" title="Image updated">{notice}</Feedback>}
    <div>
      <label htmlFor={`product-images-${productId}`} className="flex min-h-40 cursor-pointer flex-col items-center justify-center gap-3 border border-dashed border-border-strong bg-surface-raised px-5 py-7 text-center text-small text-text hover:bg-surface-sunken focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-text">
        <ImagePlus aria-hidden="true" size={24} /><strong>Choose product images</strong><span className="text-caption text-text-muted">Select one or more photos from your device</span>
        <input
          ref={inputRef}
          id={`product-images-${productId}`}
          className="sr-only"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          aria-label="Choose product images"
          disabled={cropBusy}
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
        <Image className="aspect-[3/4] w-full bg-surface-sunken object-cover" src={upload.previewUrl} alt="" width={900} height={1200} unoptimized />
        <p className="mt-3 mb-2 break-words text-caption text-text-muted">{upload.file.name}</p>
        <label className="grid min-w-0 gap-1 text-caption text-text" htmlFor={`upload-alt-${upload.id}`}>Image description <span className="text-text-muted">Required</span></label>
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
          <Button type="button" disabled={uploadingId !== null || deleting || upload.cleanupRequired} onClick={() => void uploadFile(upload)}>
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
        const busy = savingAltId !== null || uploadingId !== null || deleting;
        const activeUpload = item.storageState === "uploading" && item.uploadActive !== false;
        return <article key={item.id} className="min-w-0 border border-border p-3">
          {item.storageState === "uploading" || item.storageState === "deleting"
            ? <div className="grid aspect-[3/4] place-content-center bg-surface-sunken p-4 text-center text-small text-text-muted" role="status">{item.storageState === "uploading" ? activeUpload ? "Image upload is in progress. This gallery updates automatically when it finishes." : "Upload was interrupted. Remove this image to clean it up." : "Image removal is pending. Use Remove image to retry."}</div>
            : <Image className="aspect-[3/4] w-full bg-surface-sunken object-cover" src={item.url} alt={item.altText} width={900} height={1200} unoptimized />}
          {index === 0 && item.storageState === "ready" && <span className="mt-3 inline-flex w-fit border border-border px-2 py-1 text-caption">Cover image</span>}
          <label className="mt-3 grid min-w-0 gap-1 text-caption text-text" htmlFor={`media-alt-${item.id}`}>Image description</label>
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
            {(!activeUpload || item.storageState !== "uploading") && <IconButton label="Remove image" disabled={busy} onClick={() => { setDeleteError(""); setPendingDelete(item); }}><Trash2 aria-hidden="true" size={16} /></IconButton>}
          </div>
          <p className="sr-only" aria-live="polite">Image {index + 1} of {media.length}</p>
        </article>;
      })}
    </div>}

    {uploads.length > 0 && <p className="sr-only" role="status">{uploads.length} image {uploads.length === 1 ? "file is" : "files are"} ready for upload.</p>}
    <Dialog
      open={cropSource !== null}
      labelledBy={`crop-product-image-title-${productId}`}
      describedBy={`crop-product-image-description-${productId}`}
      cancelDisabled={cropBusy}
      onCancel={cancelCrop}
      className="max-h-[min(94vh,52rem)] w-[min(46rem,calc(100vw-1rem))] p-4 sm:p-7"
    >
      {cropSource && <>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id={`crop-product-image-title-${productId}`} className="m-0 font-display text-title font-normal">Crop product image</h2>
            <p id={`crop-product-image-description-${productId}`} className="mt-2 text-small text-text-muted">Move the image to adjust its framing. This 3:4 preview matches product images in the storefront.</p>
          </div>
          <p className="m-0 max-w-full break-all text-caption text-text-muted">{cropSource.file.name}</p>
        </div>
        {cropError && <div className="mt-4"><Feedback title="Image could not be prepared">{cropError} Your selected image is still available to try again or cancel.</Feedback></div>}
        <div
          ref={cropPreviewRef}
          className="relative mx-auto mt-5 aspect-[3/4] w-full max-w-sm touch-none select-none overflow-hidden bg-surface-sunken"
          onPointerDown={beginCropDrag}
          onPointerMove={moveCropDrag}
          onPointerUp={endCropDrag}
          onPointerCancel={endCropDrag}
          aria-label="Live 3 to 4 product image crop preview. Drag to reposition."
        >
          <Image
            src={cropSource.previewUrl}
            alt=""
            fill
            unoptimized
            draggable={false}
            onLoad={(event) => setCropImageSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
            className="pointer-events-none object-cover"
            style={{ transform: `translate(${cropX * cropLimits.x}px, ${cropY * cropLimits.y}px) scale(${cropZoom})` }}
          />
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 border border-white/80 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.35)]" />
        </div>
        <fieldset disabled={cropBusy} className="mt-5 grid gap-4 border-0 p-0">
          <legend className="sr-only">Adjust image framing</legend>
          <label className="grid gap-2 text-small text-text" htmlFor={`crop-zoom-${productId}`}>
            Zoom <span className="text-caption text-text-muted">{cropZoom.toFixed(1)}×</span>
            <input id={`crop-zoom-${productId}`} type="range" min="1" max="3" step="0.1" value={cropZoom} aria-valuetext={`${cropZoom.toFixed(1)} times zoom`} onChange={(event) => changeCropZoom(Number(event.currentTarget.value))} />
          </label>
          <label className="grid gap-2 text-small text-text" htmlFor={`crop-horizontal-${productId}`}>
            Horizontal position
            <input id={`crop-horizontal-${productId}`} type="range" min="-100" max="100" step="1" value={cropOffsetXPercent} aria-valuetext={`${cropOffsetXPercent} percent from centre`} onChange={(event) => setCropPosition("x", Number(event.currentTarget.value))} />
          </label>
          <label className="grid gap-2 text-small text-text" htmlFor={`crop-vertical-${productId}`}>
            Vertical position
            <input id={`crop-vertical-${productId}`} type="range" min="-100" max="100" step="1" value={cropOffsetYPercent} aria-valuetext={`${cropOffsetYPercent} percent from centre`} onChange={(event) => setCropPosition("y", Number(event.currentTarget.value))} />
          </label>
        </fieldset>
        <label className="mt-5 grid gap-1 text-caption text-text" htmlFor={`crop-alt-${productId}`}>Image description <span className="text-text-muted">Required</span></label>
        <input
          id={`crop-alt-${productId}`}
          className="min-h-12 w-full border border-border-strong bg-surface-raised px-3 py-2 text-body-lg text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text aria-[invalid=true]:border-danger"
          value={cropAltText}
          maxLength={maximumAltTextLength}
          disabled={cropBusy}
          aria-invalid={Boolean(cropAltError)}
          aria-describedby={cropAltError ? `crop-alt-error-${productId}` : undefined}
          onChange={(event) => { setCropAltText(event.target.value); setCropAltError(""); }}
        />
        {cropAltError && <p id={`crop-alt-error-${productId}`} className="mt-1 text-caption text-danger" role="alert">{cropAltError}</p>}
        <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <Button type="button" variant="secondary" className="min-h-12 px-5 py-3" disabled={cropBusy} onClick={cancelCrop}>Cancel</Button>
          <Button type="button" className="min-h-12 px-5 py-3" disabled={cropBusy || uploadingId !== null || deleting} aria-busy={cropBusy} onClick={() => void cropAndUpload()}>
            {cropBusy && <LoaderCircle aria-hidden="true" className="animate-spin" size={16} />}
            {cropBusy ? "Processing and uploading…" : "Crop & upload"}
          </Button>
        </div>
        {cropQueue.length > 1 && <p className="sr-only" aria-live="polite">Image {cropSource.id} of {cropQueue.length} is being cropped.</p>}
      </>}
    </Dialog>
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
