import assert from "node:assert/strict";
import test from "node:test";
import type { CatalogueAdapter } from "../../src/catalogue/adapter";
import { unavailableCatalogueAdapter } from "../../src/catalogue/adapter";
import { CatalogueError } from "../../src/catalogue/errors";
import type { ProductImageCrop } from "../../src/catalogue/crop-product-image";
import { ProductMediaEditor } from "../../src/catalogue/product-media-editor";
import { mockCatalogueAdapter } from "../support/catalogue/mock-adapter";
import type { ProductMedia } from "../../src/catalogue/types";
import { maximumProductImageBytes } from "../../src/catalogue/media-validation";
import { deferred, dom, testing, validProduct } from "../support/interaction-test-setup";

let nextBlob = 0;
let nextMediaId = 0;
const revokedBlobUrls: string[] = [];
Object.defineProperty(URL, "createObjectURL", { configurable: true, value: () => `blob:media-test-${++nextBlob}` });
Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: (url: string) => { revokedBlobUrls.push(url); } });

function media(overrides: Partial<ProductMedia> = {}): ProductMedia {
  return { id: `media-${++nextMediaId}`, productId: validProduct().id, url: "https://example.test/product.webp", altText: "Olive linen shirt", position: 0, ...overrides };
}

function imageFile(name = "linen.webp", type = "image/webp", size = 4): File {
  return new dom.window.File([new Uint8Array(size)], name, { type }) as unknown as File;
}

function renderMedia(adapter: CatalogueAdapter, processImage: (file: File, crop: ProductImageCrop) => Promise<File> = async (file) => new File([file], file.name.replace(/\.[^.]+$/, "-cropped.webp"), { type: "image/webp" }), onDirtyChange?: (dirty: boolean) => void) {
  return testing.render(<ProductMediaEditor adapter={adapter} productId={validProduct().id} processImage={processImage} onDirtyChange={onDirtyChange} />);
}

test("media gallery exposes loading, an accessible empty state and retry after a failed load", async () => {
  let attempts = 0;
  const delayed = deferred<ProductMedia[]>();
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listProductMedia() {
      attempts += 1;
      if (attempts === 1) throw new Error("Temporary media read failure");
      if (attempts === 2) return delayed.promise;
      return [];
    },
  };
  renderMedia(adapter);
  await testing.screen.findByRole("alert");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Try again" }));
  assert.equal(testing.screen.getByRole("status").getAttribute("aria-busy"), "true");
  await testing.act(async () => { delayed.resolve([]); await delayed.promise; });
  await testing.screen.findByText("No product images yet");
  assert.equal(attempts, 2);
  assert.ok(testing.screen.getByLabelText("Choose product images"));
});

test("production media controls fail closed with a clear storage-unavailable message", async () => {
  renderMedia(unavailableCatalogueAdapter);
  await testing.screen.findByText("Secure product image management is unavailable until the media storage service is connected.");
  assert.ok(testing.screen.getByLabelText("Choose product images"));
  assert.equal(testing.screen.queryByText("No product images yet"), null);
});

test("media upload validates type and size before creating previews", async () => {
  const adapter: CatalogueAdapter = { ...unavailableCatalogueAdapter, async listProductMedia() { return []; } };
  renderMedia(adapter);
  await testing.screen.findByText("No product images yet");
  const input = testing.screen.getByLabelText("Choose product images") as HTMLInputElement;
  const rejected = [imageFile("dress.gif", "image/gif"), imageFile("large.png", "image/png", maximumProductImageBytes + 1)];
  testing.fireEvent.change(input, { target: { files: rejected } });
  await testing.screen.findByText("dress.gif: Choose a JPEG, PNG or WebP image.");
  assert.ok(testing.screen.getByText("large.png: Choose an image no larger than 10 MB."));
  assert.equal(testing.screen.queryByRole("img"), null);
});

test("selecting a product image opens the crop step without uploading and cancel preserves the gallery", async () => {
  const existing = media({ id: "existing-before-crop", altText: "Existing product photo" });
  let uploadCalls = 0;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listProductMedia() { return [existing]; },
    async uploadProductMedia() { uploadCalls += 1; return media({ id: "unexpected-upload" }); },
  };
  renderMedia(adapter);
  await testing.screen.findByRole("img", { name: existing.altText });
  testing.fireEvent.change(testing.screen.getByLabelText("Choose product images"), { target: { files: [imageFile()] } });

  const dialog = await testing.screen.findByRole("dialog", { name: "Crop product image" });
  assert.ok(testing.within(dialog).getByLabelText(/^Zoom/));
  assert.ok(testing.within(dialog).getByLabelText("Horizontal position"));
  assert.ok(testing.within(dialog).getByLabelText("Vertical position"));
  testing.fireEvent.change(testing.within(dialog).getByLabelText(/^Zoom/), { target: { value: "1.5" } });
  testing.fireEvent.change(testing.within(dialog).getByLabelText("Horizontal position"), { target: { value: "50" } });
  assert.equal(uploadCalls, 0, "selection and crop adjustments must not call the upload adapter");

  testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Cancel" }));
  assert.equal(testing.screen.queryByRole("dialog", { name: "Crop product image" }), null);
  assert.ok(testing.screen.getByRole("img", { name: existing.altText }));
  assert.equal(testing.screen.queryByRole("img", { name: "" }), null);
  assert.equal(uploadCalls, 0);
});

test("Crop & upload sends the processed image once and preserves existing media", async () => {
  const existing = media({ id: "existing-before-confirm", altText: "Existing product photo" });
  const pendingUpload = deferred<ProductMedia>();
  const processed = new File(["cropped bytes"], "linen-set-cropped.webp", { type: "image/webp" });
  let uploadCount = 0;
  let received: File | null = null;
  const saved = media({ id: "cropped-result", url: "https://example.test/cropped.webp", altText: "Front of linen set", position: 1 });
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listProductMedia() { return [existing]; },
    async uploadProductMedia(_productId, file, altText) {
      uploadCount += 1;
      received = file;
      assert.equal(altText, "Front of linen set");
      return pendingUpload.promise;
    },
  };
  renderMedia(adapter, async () => processed);
  await testing.screen.findByRole("img", { name: existing.altText });
  testing.fireEvent.change(testing.screen.getByLabelText("Choose product images"), { target: { files: [imageFile("linen-set.png", "image/png")] } });
  const dialog = await testing.screen.findByRole("dialog", { name: "Crop product image" });
  testing.fireEvent.change(testing.within(dialog).getByLabelText("Image description Required"), { target: { value: "Front of linen set" } });
  const confirm = testing.within(dialog).getByRole("button", { name: "Crop & upload" });
  testing.fireEvent.click(confirm);
  testing.fireEvent.click(confirm);
  await testing.screen.findByRole("button", { name: "Processing and uploading…" });
  assert.equal(uploadCount, 1, "duplicate confirmation must not start a second upload");
  assert.equal(received, processed, "the original selected file must never be sent");
  assert.equal((received as File).type, "image/webp");

  await testing.act(async () => { pendingUpload.resolve(saved); await pendingUpload.promise; });
  await testing.screen.findByRole("img", { name: saved.altText });
  assert.ok(testing.screen.getByRole("img", { name: existing.altText }));
  assert.equal(testing.screen.queryByRole("dialog", { name: "Crop product image" }), null);
  assert.ok(testing.screen.getByText("Image uploaded."));
});

test("crop failures keep the selected source available for a corrected retry", async () => {
  let processingAttempts = 0;
  let uploadAttempts = 0;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listProductMedia() { return []; },
    async uploadProductMedia() { uploadAttempts += 1; return media({ id: "saved-after-crop-retry" }); },
  };
  renderMedia(adapter, async () => {
    processingAttempts += 1;
    if (processingAttempts === 1) throw new Error("The image could not be decoded.");
    return new File(["cropped"], "linen-cropped.webp", { type: "image/webp" });
  });
  await testing.screen.findByText("No product images yet");
  testing.fireEvent.change(testing.screen.getByLabelText("Choose product images"), { target: { files: [imageFile("keep-me.png", "image/png")] } });
  const dialog = await testing.screen.findByRole("dialog", { name: "Crop product image" });
  testing.fireEvent.change(testing.within(dialog).getByLabelText("Image description Required"), { target: { value: "Linen garment" } });
  testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Crop & upload" }));

  const error = await testing.screen.findByRole("alert");
  assert.match(error.textContent ?? "", /The image could not be decoded/);
  assert.ok(testing.screen.getByText("keep-me.png"));
  assert.equal(uploadAttempts, 0);
  testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Crop & upload" }));
  await testing.screen.findByRole("img", { name: "Olive linen shirt" });
  assert.equal(processingAttempts, 2);
  assert.equal(uploadAttempts, 1);
});

test("media upload keeps failed files for retry and shows confirmed images on success", async () => {
  let attempts = 0;
  let received: { file: File; altText: string } | undefined;
  const saved = media({ id: "saved-image", url: "https://example.test/saved.webp", altText: "Olive linen shirt" });
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listProductMedia() { return []; },
    async uploadProductMedia(_productId, file, altText) {
      attempts += 1;
      received = { file, altText };
      if (attempts === 1) throw new CatalogueError("Temporary storage failure", "STORAGE_UNAVAILABLE", 503);
      return saved;
    },
  };
  renderMedia(adapter);
  await testing.screen.findByText("No product images yet");
  const file = imageFile();
  testing.fireEvent.change(testing.screen.getByLabelText("Choose product images"), { target: { files: [file] } });
  const alt = await testing.screen.findByLabelText("Image description Required") as HTMLInputElement;
  testing.fireEvent.change(alt, { target: { value: "Olive linen shirt" } });
  const uploadButton = testing.screen.getByRole("button", { name: "Crop & upload" });
  testing.fireEvent.click(uploadButton);
  await testing.screen.findByText("Upload failed");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Try again" }));
  await testing.screen.findByRole("img", { name: "Olive linen shirt" });
  assert.equal(attempts, 2);
  assert.equal(received?.file.name, "linen-cropped.webp");
  assert.equal(received?.altText, "Olive linen shirt");
  assert.ok(testing.screen.getByText("Image uploaded."));
  assert.ok(testing.screen.getByText("Cover image"), "successful upload response is immediately treated as ready media");
});

test("failed persisted uploads refresh for cleanup and retain the selected file for retry", async () => {
  let uploadAttempts = 0;
  let listAttempts = 0;
  const incomplete = media({ id: "incomplete-upload", storageState: "uploading", uploadActive: false });
  const saved = media({ id: "saved-after-cleanup" });
  let incompletePresent = false;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listProductMedia() {
      listAttempts += 1;
      return incompletePresent ? [{ ...incomplete }] : [];
    },
    async uploadProductMedia() {
      uploadAttempts += 1;
      if (uploadAttempts === 1) { incompletePresent = true; throw new CatalogueError("Temporary storage failure", "STORAGE_UNAVAILABLE", 503); }
      return saved;
    },
    async deleteProductMedia() { incompletePresent = false; },
  };
  renderMedia(adapter);
  await testing.screen.findByText("No product images yet");
  const file = imageFile("recover-me.webp");
  testing.fireEvent.change(testing.screen.getByLabelText("Choose product images"), { target: { files: [file] } });
  const alt = await testing.screen.findByLabelText("Image description Required");
  testing.fireEvent.change(alt, { target: { value: "Olive linen shirt" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Crop & upload" }));
  await testing.screen.findByText("Temporary storage failure");
  assert.ok(testing.screen.getByText("Remove the incomplete image below before retrying this file."));
  assert.equal((testing.screen.getByRole("button", { name: "Try again" }) as HTMLButtonElement).disabled, true);
  assert.equal(listAttempts, 2, "the persisted media list is refreshed after failure");

  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Remove image" }));
  testing.fireEvent.click(testing.screen.getAllByRole("button", { name: "Remove image" })[1]!);
  await testing.screen.findByText("Image removed.");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Try again" }));
  await testing.screen.findByText("Image uploaded.");
  assert.equal(uploadAttempts, 2);
  assert.ok(testing.screen.getByRole("img", { name: "Olive linen shirt" }));
});

test("active uploads cannot be removed and the gallery refreshes when another upload finishes", async () => {
  let active = true;
  const inProgress = media({ id: "remote-active-upload", storageState: "uploading", uploadActive: true });
  const completed = media({ ...inProgress, storageState: "ready", uploadActive: undefined });
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listProductMedia() { return [{ ...(active ? inProgress : completed) }]; },
    async deleteProductMedia() { throw new Error("An active upload must not be removed."); },
  };
  renderMedia(adapter);
  await testing.screen.findByText("Image upload is in progress. This gallery updates automatically when it finishes.");
  assert.equal(testing.screen.queryByRole("button", { name: "Remove image" }), null);

  active = false;
  testing.fireEvent.focus(window);
  await testing.screen.findByRole("img", { name: "Olive linen shirt" });
  assert.ok(testing.screen.getByRole("button", { name: "Remove image" }));
});

test("media alternative text and confirmed removal update the gallery", async () => {
  const first = media({ id: "image-one", url: "https://example.test/one.webp", altText: "Olive shirt", position: 0 });
  const second = media({ id: "image-two", url: "https://example.test/two.webp", altText: "Wine dress", position: 1 });
  const records = [first, second];
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listProductMedia() { return records.map((item) => ({ ...item })); },
    async updateProductMedia(id, input) {
      const index = records.findIndex((item) => item.id === id);
      records[index] = { ...records[index]!, ...input };
      return { ...records[index]! };
    },
    async deleteProductMedia(id) {
      const index = records.findIndex((item) => item.id === id);
      records.splice(index, 1);
    },
  };
  let mediaDirty = false;
  renderMedia(adapter, undefined, (dirty) => { mediaDirty = dirty; });
  await testing.screen.findByRole("img", { name: "Olive shirt" });
  const alt = testing.screen.getAllByLabelText("Image description")[0] as HTMLInputElement;
  testing.fireEvent.change(alt, { target: { value: "Olive linen top" } });
  testing.fireEvent.click(testing.screen.getAllByRole("button", { name: "Cancel" })[0]!);
  assert.equal(alt.value, "Olive shirt");
  testing.fireEvent.change(alt, { target: { value: "Olive linen top" } });
  testing.fireEvent.click(testing.screen.getAllByRole("button", { name: "Save text" })[0]!);
  await testing.screen.findByRole("img", { name: "Olive linen top" });
  assert.equal(records[0]?.altText, "Olive linen top");
  assert.ok(testing.screen.getByText("Cover image"), "description update response keeps the first image marked as the cover");
  testing.fireEvent.change(alt, { target: { value: "Unsubmitted description" } });
  await testing.waitFor(() => assert.equal(mediaDirty, true));

  testing.fireEvent.click(testing.screen.getAllByRole("button", { name: "Remove image" })[0]!);
  const dialog = testing.screen.getByRole("dialog", { name: "Remove this product image?" });
  testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Remove image" }));
  await testing.screen.findByText("Image removed.");
  await testing.waitFor(() => assert.equal(mediaDirty, false), { timeout: 1_500 });
  assert.equal(records.length, 1);
  assert.equal(testing.screen.getAllByRole("img").length, 1);
});

test("failed image removal keeps confirmation open and allows retry", async () => {
  let attempts = 0;
  const item = media({ id: "remove-retry", altText: "Wine linen dress" });
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listProductMedia() { return [item]; },
    async deleteProductMedia() {
      attempts += 1;
      if (attempts === 1) throw new Error("Temporary delete failure");
    },
  };
  renderMedia(adapter);
  await testing.screen.findByRole("img", { name: "Wine linen dress" });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Remove image" }));
  let dialog = testing.screen.getByRole("dialog", { name: "Remove this product image?" });
  testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Remove image" }));
  await testing.screen.findByText("Image could not be removed");
  assert.ok(testing.screen.getByRole("dialog", { name: "Remove this product image?" }), "failed delete keeps its confirmation available");
  dialog = testing.screen.getByRole("dialog", { name: "Remove this product image?" });
  testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Remove image" }));
  await testing.screen.findByText("Image removed.");
  assert.equal(attempts, 2);
  assert.equal(testing.screen.queryByRole("img", { name: "Wine linen dress" }), null);
});

test("a list request started before upload cannot replace the uploaded image", async () => {
  const initialRead = deferred<ProductMedia[]>();
  const saved = media({ id: "uploaded-during-read", url: "https://example.test/new.webp", altText: "New linen shirt" });
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listProductMedia() { return initialRead.promise; },
    async uploadProductMedia() { return saved; },
  };
  renderMedia(adapter);
  testing.fireEvent.change(testing.screen.getByLabelText("Choose product images"), { target: { files: [imageFile()] } });
  testing.fireEvent.change(await testing.screen.findByLabelText("Image description Required"), { target: { value: "New linen shirt" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Crop & upload" }));
  await testing.screen.findByText("Image uploaded.");
  await testing.act(async () => {
    initialRead.resolve([]);
    await initialRead.promise;
  });
  await testing.screen.findByRole("img", { name: "New linen shirt" });
});

test("a list request started during upload cannot replace the committed gallery", async () => {
  const uploadResult = deferred<ProductMedia>();
  const pendingRead = deferred<ProductMedia[]>();
  const saved = media({ id: "upload-during-read", url: "https://example.test/committed.webp", altText: "Committed linen shirt" });
  const initialAdapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listProductMedia() { return []; },
    async uploadProductMedia() { return uploadResult.promise; },
  };
  const refreshedAdapter: CatalogueAdapter = {
    ...initialAdapter,
    async listProductMedia() { return pendingRead.promise; },
  };
  const view = renderMedia(initialAdapter);
  await testing.screen.findByText("No product images yet");
  testing.fireEvent.change(testing.screen.getByLabelText("Choose product images"), { target: { files: [imageFile()] } });
  testing.fireEvent.change(await testing.screen.findByLabelText("Image description Required"), { target: { value: saved.altText } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Crop & upload" }));
  await testing.screen.findByRole("button", { name: "Processing and uploading…" });

  view.rerender(<ProductMediaEditor adapter={refreshedAdapter} productId={validProduct().id} />);
  await testing.act(async () => {
    uploadResult.resolve(saved);
    await uploadResult.promise;
  });
  await testing.screen.findByText("Image uploaded.");
  await testing.act(async () => {
    pendingRead.resolve([]);
    await pendingRead.promise;
  });
  assert.ok(testing.screen.getByRole("img", { name: saved.altText }));
});

test("a list request started during an alt-text save cannot restore older media metadata", async () => {
  const item = media({ id: "alt-read-race", altText: "Original garment" });
  const saveResult = deferred<ProductMedia>();
  const pendingRead = deferred<ProductMedia[]>();
  const initialAdapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listProductMedia() { return [item]; },
    async updateProductMedia(_id, input) { return saveResult.promise.then(() => ({ ...item, ...input })); },
  };
  const refreshedAdapter: CatalogueAdapter = {
    ...initialAdapter,
    async listProductMedia() { return pendingRead.promise; },
  };
  const view = renderMedia(initialAdapter);
  await testing.screen.findByRole("img", { name: item.altText });
  const input = testing.screen.getByLabelText("Image description") as HTMLInputElement;
  testing.fireEvent.change(input, { target: { value: "Committed garment description" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Save text" }));

  view.rerender(<ProductMediaEditor adapter={refreshedAdapter} productId={validProduct().id} />);
  await testing.act(async () => {
    saveResult.resolve(item);
    await saveResult.promise;
  });
  await testing.screen.findByText("Image description saved.");
  await testing.act(async () => {
    pendingRead.resolve([item]);
    await pendingRead.promise;
  });
  assert.ok(testing.screen.getByRole("img", { name: "Committed garment description" }));
});

test("gallery polling does not overlap slow reads and upload completion upserts a refreshed media item", async () => {
  const active = media({ id: "polling-upload", storageState: "uploading", uploadActive: true });
  const saved = media({ id: "polling-upload", altText: "Committed polling image", url: "https://example.test/polling.webp" });
  const pendingRefresh = deferred<ProductMedia[]>();
  const pendingUpload = deferred<ProductMedia>();
  let listCalls = 0;
  let poll: (() => void) | undefined;
  const originalSetInterval = window.setInterval;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listProductMedia() {
      listCalls += 1;
      if (listCalls === 1) return [active];
      if (listCalls === 2) return pendingRefresh.promise;
      return [saved];
    },
    async uploadProductMedia() { return pendingUpload.promise; },
  };
  window.setInterval = ((callback: TimerHandler) => { poll = callback as () => void; return 17; }) as typeof window.setInterval;
  try {
    renderMedia(adapter);
    await testing.screen.findByText("Image upload is in progress. This gallery updates automatically when it finishes.");
    await testing.waitFor(() => assert.ok(poll));
    await testing.act(async () => { poll?.(); await Promise.resolve(); });
    await testing.act(async () => { poll?.(); await Promise.resolve(); });
    assert.equal(listCalls, 2, "a slow background read is not continually superseded by interval ticks");

    testing.fireEvent.change(testing.screen.getByLabelText("Choose product images"), { target: { files: [imageFile()] } });
    testing.fireEvent.change(await testing.screen.findByLabelText("Image description Required"), { target: { value: saved.altText } });
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Crop & upload" }));
    await testing.screen.findByRole("button", { name: "Processing and uploading…" });
    await testing.act(async () => { pendingRefresh.resolve([active]); await pendingRefresh.promise; });
    await testing.act(async () => { poll?.(); await Promise.resolve(); });
    assert.equal(listCalls, 3);
    await testing.act(async () => { pendingUpload.resolve(saved); await pendingUpload.promise; });
    await testing.screen.findByText("Image uploaded.");
    assert.equal(testing.screen.getAllByRole("img", { name: saved.altText }).length, 1,
      "the refresh and upload response for the same ID leave one gallery entry");
  } finally {
    window.setInterval = originalSetInterval;
  }
});

test("a background refresh cannot leave a failed-upload foreground reload stuck", async () => {
  const active = media({ id: "foreground-reload", storageState: "uploading", uploadActive: true });
  const pendingRefresh = deferred<ProductMedia[]>();
  const pendingLoad = deferred<ProductMedia[]>();
  let listCalls = 0;
  let poll: (() => void) | undefined;
  const originalSetInterval = window.setInterval;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listProductMedia() {
      listCalls += 1;
      if (listCalls === 1) return [active];
      if (listCalls === 2) return pendingRefresh.promise;
      return pendingLoad.promise;
    },
    async uploadProductMedia() { throw new Error("Upload outcome needs a gallery refresh"); },
  };
  window.setInterval = ((callback: TimerHandler) => { poll = callback as () => void; return 18; }) as typeof window.setInterval;
  try {
    renderMedia(adapter);
    await testing.screen.findByText("Image upload is in progress. This gallery updates automatically when it finishes.");
    await testing.waitFor(() => assert.ok(poll));
    await testing.act(async () => { poll?.(); await Promise.resolve(); });
    testing.fireEvent.change(testing.screen.getByLabelText("Choose product images"), { target: { files: [imageFile()] } });
    testing.fireEvent.change(await testing.screen.findByLabelText("Image description Required"), { target: { value: "Retry garment" } });
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Crop & upload" }));
    await testing.screen.findByRole("button", { name: "Processing and uploading…" });
    await testing.screen.findByText("Loading product images");
    await testing.act(async () => { pendingRefresh.resolve([active]); await pendingRefresh.promise; });
    await testing.act(async () => { pendingLoad.resolve([media({ id: "ready-after-retry", altText: "Ready after retry" })]); await pendingLoad.promise; });
    await testing.screen.findByRole("img", { name: "Ready after retry" });
    assert.equal(testing.screen.queryByText("Loading product images"), null,
      "background polling does not supersede the foreground load that owns the loading indicator");
  } finally {
    window.setInterval = originalSetInterval;
  }
});

test("an obsolete list failure after upload does not replace gallery success with a load error", async () => {
  const initialRead = deferred<ProductMedia[]>();
  const saved = media({ id: "uploaded-before-read-failure", url: "https://example.test/success.webp", altText: "Saved garment" });
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listProductMedia() { return initialRead.promise; },
    async uploadProductMedia() { return saved; },
  };
  renderMedia(adapter);
  testing.fireEvent.change(testing.screen.getByLabelText("Choose product images"), { target: { files: [imageFile()] } });
  testing.fireEvent.change(await testing.screen.findByLabelText("Image description Required"), { target: { value: "Saved garment" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Crop & upload" }));
  await testing.screen.findByText("Image uploaded.");
  await testing.act(async () => {
    initialRead.reject(new Error("Obsolete media read failure"));
    await initialRead.promise.catch(() => undefined);
  });
  assert.ok(testing.screen.getByRole("img", { name: "Saved garment" }));
  assert.equal(testing.screen.queryByText("Product images could not be loaded"), null);
});

test("alt text typed during a pending save remains as a draft after the submitted value saves", async () => {
  const pending = deferred<ProductMedia>();
  const item = media({ id: "alt-pending", altText: "Original shirt" });
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listProductMedia() { return [item]; },
    async updateProductMedia(_id, input) { return pending.promise.then(() => ({ ...item, ...input })); },
  };
  renderMedia(adapter);
  await testing.screen.findByRole("img", { name: "Original shirt" });
  const alt = testing.screen.getByLabelText("Image description") as HTMLInputElement;
  testing.fireEvent.change(alt, { target: { value: "Submitted description" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Save text" }));
  testing.fireEvent.change(alt, { target: { value: "Newer description" } });
  await testing.act(async () => {
    pending.resolve(item);
    await pending.promise;
  });
  assert.equal(alt.value, "Newer description");
  assert.equal(testing.screen.getByRole("img", { name: "Submitted description" }).getAttribute("alt"), "Submitted description");
  assert.ok(testing.screen.getByRole("button", { name: "Save text" }).hasAttribute("disabled") === false);
});

test("media upload controls are outside product forms", async () => {
  const item = media({ id: "move-pending", position: 0 });
  let uploads = 0;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listProductMedia() { return [item]; },
    async uploadProductMedia() { uploads += 1; return media({ id: "overlap-upload" }); },
  };
  renderMedia(adapter);
  await testing.screen.findByRole("img", { name: "Olive linen shirt" });
  const imageInput = testing.screen.getByLabelText("Choose product images") as HTMLInputElement;
  assert.equal(imageInput.closest("form"), null);
  testing.fireEvent.change(imageInput, { target: { files: [imageFile()] } });
  testing.fireEvent.change(await testing.screen.findByLabelText("Image description Required"), { target: { value: "New garment" } });
  const upload = testing.screen.getByRole("button", { name: "Crop & upload" });
  testing.fireEvent.click(upload);
  await testing.screen.findByText("Image uploaded.");
  assert.equal(uploads, 1);
});

test("mock media URLs remain live and stable across reads and alt updates, then revoke on deletion", async () => {
  const productId = validProduct().id;
  const saved = await mockCatalogueAdapter.uploadProductMedia(productId, imageFile(), "Linen garment");
  const firstRead = await mockCatalogueAdapter.listProductMedia(productId);
  const secondRead = await mockCatalogueAdapter.listProductMedia(productId);
  assert.equal(firstRead[0]?.url, saved.url);
  assert.equal(secondRead[0]?.url, saved.url);
  assert.equal(revokedBlobUrls.includes(saved.url), false);
  const updated = await mockCatalogueAdapter.updateProductMedia(saved.id, { altText: "Updated linen garment" });
  assert.equal(updated.url, saved.url);
  assert.equal((await mockCatalogueAdapter.listProductMedia(productId))[0]?.url, saved.url);
  await mockCatalogueAdapter.deleteProductMedia(saved.id);
  assert.equal(revokedBlobUrls.filter((url) => url === saved.url).length, 1);
});

test("a pending upload shows loading and an empty alternative-text value is rejected", async () => {
  const pending = deferred<ProductMedia>();
  let uploads = 0;
  const adapter: CatalogueAdapter = {
    ...unavailableCatalogueAdapter,
    async listProductMedia() { return []; },
    async uploadProductMedia() { uploads += 1; return pending.promise; },
  };
  renderMedia(adapter);
  await testing.screen.findByText("No product images yet");
  testing.fireEvent.change(testing.screen.getByLabelText("Choose product images"), { target: { files: [imageFile()] } });
  const upload = await testing.screen.findByRole("button", { name: "Crop & upload" });
  testing.fireEvent.click(upload);
  await testing.screen.findByText("Describe the garment shown in this image.");
  assert.equal(uploads, 0, "an image cannot upload without descriptive alternative text");
  const alt = testing.screen.getByLabelText("Image description Required") as HTMLInputElement;
  testing.fireEvent.change(alt, { target: { value: "Linen shirt" } });
  testing.fireEvent.click(upload);
  await testing.screen.findByRole("button", { name: "Processing and uploading…" });
  assert.equal(uploads, 1);
  await testing.act(async () => {
    pending.resolve(media({ id: "pending-image", url: "https://example.test/pending.webp", altText: "Linen shirt" }));
    await pending.promise;
  });
  await testing.screen.findByRole("img", { name: "Linen shirt" });
});
