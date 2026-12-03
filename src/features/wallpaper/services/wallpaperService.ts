import { Wallpapers } from "../../../shared/types";
import { setLocalWallpaper, removeLocalWallpaper } from "../../../shared/utils/storageUtils";

export type RotationDeg = 0 | 90 | 180 | 270;

export function normalizeRotation(deg: number): RotationDeg {
  const norm = ((deg % 360) + 360) % 360;
  if (norm === 90 || norm === 180 || norm === 270) return norm;
  return 0;
}

// ─── Image Transform & Compression ─────────────────────────────
// Rotates, resizes to a max dimension, and encodes as WebP for fast local loading.
function transformImageToBlob(
  file: File,
  maxDim = 1920,
  quality = 0.8,
  rotation: RotationDeg = 0
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let drawW = img.width;
      let drawH = img.height;
      if (drawW > maxDim || drawH > maxDim) {
        const ratio = Math.min(maxDim / drawW, maxDim / drawH);
        drawW = Math.round(drawW * ratio);
        drawH = Math.round(drawH * ratio);
      }

      const norm = normalizeRotation(rotation);
      const swap = norm === 90 || norm === 270;
      const canvas = document.createElement("canvas");
      canvas.width = swap ? drawH : drawW;
      canvas.height = swap ? drawW : drawH;

      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("Canvas 2D context unavailable"));
        return;
      }

      ctx.translate(canvas.width / 2, canvas.height / 2);
      if (norm !== 0) {
        ctx.rotate((norm * Math.PI) / 180);
      }
      ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);

      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error("Canvas toBlob failed"));
        },
        "image/webp",
        quality
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Failed to load image"));
    };
    img.src = url;
  });
}

/**
 * Generates an object URL for previewing the image at the requested rotation.
 * Caller is responsible for revoking the returned URL via URL.revokeObjectURL.
 */
export async function createRotatedPreviewUrl(
  file: File,
  rotation: RotationDeg
): Promise<string> {
  if (normalizeRotation(rotation) === 0) {
    return URL.createObjectURL(file);
  }
  const blob = await transformImageToBlob(file, 1280, 0.85, rotation);
  return URL.createObjectURL(blob);
}

// ─── Local Storage Upload ───────────────────────────────────────
export async function uploadWallpaper(
  slot: keyof Wallpapers,
  file: File,
  rotation: RotationDeg = 0
): Promise<string> {
  // 1. Rotate & compress image to WebP before saving
  const compressed = await transformImageToBlob(file, 1920, 0.8, rotation);

  // 2. Save directly to IndexedDb (Local Cache)
  const objectUrl = await setLocalWallpaper(slot, compressed);
  
  // 3. Return the exact object URL so it renders instantly
  return objectUrl;
}

export async function removeWallpaper(slot: keyof Wallpapers): Promise<void> {
  await removeLocalWallpaper(slot);
}
