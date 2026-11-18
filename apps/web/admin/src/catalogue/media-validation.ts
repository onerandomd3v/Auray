export const maximumProductImageBytes = 10 * 1024 * 1024;
export const acceptedProductImageTypes = ["image/jpeg", "image/png", "image/webp"] as const;

export function validateProductImage(file: Pick<File, "type" | "size" | "name">): string | null {
  if (!acceptedProductImageTypes.includes(file.type as typeof acceptedProductImageTypes[number])) {
    return "Choose a JPEG, PNG or WebP image.";
  }
  if (file.size <= 0) return "Choose an image with content.";
  if (file.size > maximumProductImageBytes) return "Choose an image no larger than 10 MB.";
  return null;
}
