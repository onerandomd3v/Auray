import assert from "node:assert/strict";
import test from "node:test";
import { cropProductImage, productImageCropHeight, productImageCropWidth, type CropImageEnvironment } from "../src/catalogue/crop-product-image";
import { maximumProductImageBytes } from "../src/catalogue/media-validation";

function sourceFile(size = 4): File {
  return new File([new Uint8Array(size)], "linen-set.png", { type: "image/png" });
}

function environment(blobSize = 12) {
  let drawArgs: number[] = [];
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage: (_source: CanvasImageSource, ...coordinates: number[]) => { drawArgs = coordinates; } }),
    toBlob: (callback: BlobCallback, type?: string) => callback(new Blob([new Uint8Array(blobSize)], { type })),
  } as unknown as HTMLCanvasElement;
  const source = {} as CanvasImageSource;
  const dependencies: CropImageEnvironment = {
    async load() { return { source, width: 600, height: 800 }; },
    canvas: () => canvas,
  };
  return { dependencies, canvas, getDrawArgs: () => drawArgs };
}

test("crop processing preserves a proportional 3:4 frame and returns a supported WebP file", async () => {
  const setup = environment();
  const result = await cropProductImage(sourceFile(), { zoom: 2, offsetX: 80, offsetY: -40 }, setup.dependencies);

  assert.equal(setup.canvas.width, productImageCropWidth);
  assert.equal(setup.canvas.height, productImageCropHeight);
  assert.equal(productImageCropWidth / productImageCropHeight, 3 / 4);
  assert.deepEqual(setup.getDrawArgs().slice(0, 4), [130, 210, 300, 400]);
  assert.equal(result.name, "linen-set-cropped.webp");
  assert.equal(result.type, "image/webp");
  assert.ok(result.size > 0);
});

test("crop processing rejects invalid input and oversized output before upload", async () => {
  let decoded = false;
  const large = environment(maximumProductImageBytes + 1);
  await assert.rejects(
    cropProductImage(sourceFile(), { zoom: 1, offsetX: 0, offsetY: 0 }, large.dependencies),
    /larger than 10 MB/,
  );

  const valid = environment();
  const invalidDependencies: CropImageEnvironment = {
    ...valid.dependencies,
    async load(file) { decoded = true; return valid.dependencies.load(file); },
  };
  await assert.rejects(
    cropProductImage(new File(["x"], "bad.gif", { type: "image/gif" }), { zoom: 1, offsetX: 0, offsetY: 0 }, invalidDependencies),
    /Choose a JPEG, PNG or WebP image/,
  );
  assert.equal(decoded, false, "unsupported content should be rejected before image decoding");
});
