import { maximumProductImageBytes, validateProductImage } from "./media-validation";

export const productImageCropWidth = 1200;
export const productImageCropHeight = 1600;

export type ProductImageCrop = {
  zoom: number;
  /** Relative image translation from centre to the crop edge, in the range -1..1. */
  offsetX: number;
  offsetY: number;
};

export type CropImageEnvironment = {
  load: (file: File) => Promise<{ source: CanvasImageSource; width: number; height: number }>;
  canvas: () => HTMLCanvasElement;
};

const browserEnvironment: CropImageEnvironment = {
  async load(file) {
    const url = URL.createObjectURL(file);
    try {
      const image = new window.Image();
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error("The selected image could not be decoded."));
        image.src = url;
      });
      return { source: image, width: image.naturalWidth, height: image.naturalHeight };
    } finally {
      URL.revokeObjectURL(url);
    }
  },
  canvas: () => document.createElement("canvas"),
};

export function productImageCropOffsetLimits(
  imageWidth: number,
  imageHeight: number,
  zoom: number,
  viewportWidth: number,
  viewportHeight: number,
) {
  const scale = Math.max(viewportWidth / imageWidth, viewportHeight / imageHeight) * zoom;
  return {
    x: Math.max(0, (imageWidth * scale - viewportWidth) / 2),
    y: Math.max(0, (imageHeight * scale - viewportHeight) / 2),
    scale,
  };
}

export async function cropProductImage(
  file: File,
  crop: ProductImageCrop,
  environment: CropImageEnvironment = browserEnvironment,
): Promise<File> {
  const inputError = validateProductImage(file);
  if (inputError) throw new Error(inputError);

  const { source, width, height } = await environment.load(file);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1 || width * height > 25_000_000) {
    throw new Error("Choose a valid image with no more than 25 megapixels.");
  }
  if (!Number.isFinite(crop.zoom) || crop.zoom < 1 || crop.zoom > 3) throw new Error("The crop zoom is invalid.");

  const widthScale = productImageCropWidth / width;
  const heightScale = productImageCropHeight / height;
  const baseScale = Math.max(widthScale, heightScale);
  if (!Number.isFinite(crop.offsetX) || crop.offsetX < -1 || crop.offsetX > 1
    || !Number.isFinite(crop.offsetY) || crop.offsetY < -1 || crop.offsetY > 1) {
    throw new Error("The crop position is invalid.");
  }
  const sourceWidth = productImageCropWidth / (baseScale * crop.zoom);
  const sourceHeight = productImageCropHeight / (baseScale * crop.zoom);
  const sourceX = clamp((width - sourceWidth) / 2 - crop.offsetX * (width - sourceWidth) / 2, 0, width - sourceWidth);
  const sourceY = clamp((height - sourceHeight) / 2 - crop.offsetY * (height - sourceHeight) / 2, 0, height - sourceHeight);

  const canvas = environment.canvas();
  canvas.width = productImageCropWidth;
  canvas.height = productImageCropHeight;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Your browser could not prepare the cropped image. Try another browser.");
  context.drawImage(source, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, productImageCropWidth, productImageCropHeight);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((result) => result ? resolve(result) : reject(new Error("Your browser could not encode the cropped image. Try again.")), "image/webp", 0.9);
  });
  if (blob.size < 1 || blob.size > maximumProductImageBytes) {
    throw new Error("The cropped image is larger than 10 MB. Zoom in or choose a smaller source image.");
  }
  if (blob.type !== "image/webp") throw new Error("Your browser could not create a supported WebP image. Try another browser.");

  const name = file.name.replace(/\.[^.]+$/, "") || "product-image";
  return new File([blob], `${name}-cropped.webp`, { type: "image/webp", lastModified: Date.now() });
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}
