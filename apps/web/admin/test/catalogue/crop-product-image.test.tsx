import assert from "node:assert/strict";
import test from "node:test";
import { cropProductImage, productImageCropHeight, productImageCropOffsetLimits, productImageCropWidth, type CropImageEnvironment } from "../../src/catalogue/crop-product-image";
import { maximumProductImageBytes } from "../../src/catalogue/media-validation";

function sourceFile(size = 4): File {
  return new File([new Uint8Array(size)], "linen-set.png", { type: "image/png" });
}

function environment(blobSize = 12, width = 600, height = 800) {
  let drawArgs: number[] = [];
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage: (_source: CanvasImageSource, ...coordinates: number[]) => { drawArgs = coordinates; } }),
    toBlob: (callback: BlobCallback, type?: string) => callback(new Blob([new Uint8Array(blobSize)], { type })),
  } as unknown as HTMLCanvasElement;
  const source = {} as CanvasImageSource;
  const dependencies: CropImageEnvironment = {
    async load() { return { source, width, height }; },
    canvas: () => canvas,
  };
  return { dependencies, canvas, getDrawArgs: () => drawArgs };
}

test("normalized framing matches a smaller preview at zoom with nonzero horizontal and vertical offsets", async () => {
  const setup = environment();
  const previewLimits = productImageCropOffsetLimits(600, 800, 2, 300, 400);
  assert.deepEqual({ x: previewLimits.x, y: previewLimits.y }, { x: 150, y: 200 });

  // A 150px right drag and 50px up drag in a 300×400 preview are +100% X and -25% Y.
  const result = await cropProductImage(sourceFile(), { zoom: 2, offsetX: 1, offsetY: -0.25 }, setup.dependencies);

  assert.equal(setup.canvas.width, productImageCropWidth);
  assert.equal(setup.canvas.height, productImageCropHeight);
  assert.equal(productImageCropWidth / productImageCropHeight, 3 / 4);
  assert.deepEqual(setup.getDrawArgs().slice(0, 4), [0, 250, 300, 400]);
  assert.equal(result.name, "linen-set-cropped.webp");
  assert.equal(result.type, "image/webp");
  assert.ok(result.size > 0);
});

test("the same normalized framing exports identically across preview sizes", async () => {
  const expectedSourceRect = [75, 250, 300, 400];
  for (const [previewWidth, previewHeight] of [[240, 320], [300, 400], [360, 480]]) {
    const setup = environment();
    const limits = productImageCropOffsetLimits(600, 800, 2, previewWidth, previewHeight);
    assert.equal(limits.x * 0.5, previewWidth / 4);
    assert.equal(limits.y * 0.5, previewHeight / 4);

    await cropProductImage(sourceFile(), { zoom: 2, offsetX: 0.5, offsetY: -0.25 }, setup.dependencies);
    assert.deepEqual(setup.getDrawArgs().slice(0, 4), expectedSourceRect);
  }
});

test("zoom bounds and normalized crop offsets stay within the source image edges", async () => {
  const setup = environment();
  for (const offset of [-1, 1]) {
    await cropProductImage(sourceFile(), { zoom: 3, offsetX: offset, offsetY: offset }, setup.dependencies);
    const [sourceX, sourceY, sourceWidth, sourceHeight] = setup.getDrawArgs();
    assert.ok(sourceX >= 0 && sourceX + sourceWidth <= 600);
    assert.ok(sourceY >= 0 && sourceY + sourceHeight <= 800);
  }

  for (const zoom of [0.9, 3.1]) {
    await assert.rejects(cropProductImage(sourceFile(), { zoom, offsetX: 0, offsetY: 0 }, setup.dependencies), /zoom is invalid/);
  }
  await assert.rejects(cropProductImage(sourceFile(), { zoom: 2, offsetX: 1.01, offsetY: 0 }, setup.dependencies), /position is invalid/);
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
