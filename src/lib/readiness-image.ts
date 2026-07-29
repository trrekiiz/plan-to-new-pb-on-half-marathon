const ACCEPTED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const MAX_DIMENSION = 1_800;

function extensionFor(type: string) {
  if (type === "image/png") return "png";
  if (type === "image/jpeg") return "jpg";
  return "webp";
}

function canvasBlob(canvas: HTMLCanvasElement, type: string, quality: number) {
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
}

export async function prepareReadinessScreenshot(file: File) {
  if (!ACCEPTED_TYPES.has(file.type)) {
    throw new Error("รองรับภาพหน้าจอ JPG, PNG และ WebP เท่านั้น");
  }
  if (file.size > MAX_INPUT_BYTES) {
    throw new Error("ภาพหน้าจอต้องมีขนาดไม่เกิน 8 MB");
  }

  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_DIMENSION / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable");
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();

    const converted = await canvasBlob(canvas, "image/webp", 0.9);
    if (!converted || converted.size >= file.size) return file;
    const baseName = file.name.replace(/\.[^.]+$/, "") || "morning-readiness";
    return new File([converted], `${baseName}.webp`, { type: "image/webp", lastModified: file.lastModified });
  } catch {
    // Some older browsers cannot decode every otherwise-valid image. Keep the
    // original so upload/manual review still works instead of blocking the user.
    return new File([file], file.name || `morning-readiness.${extensionFor(file.type)}`, {
      type: file.type,
      lastModified: file.lastModified,
    });
  }
}
