// What the Lightbox's toolbar does with an image: copy, download, open in another app.
import type { GookoClient } from "../client.ts";

/** Converts an image URL to PNG Blob via canvas and writes it to the system clipboard. */
export async function copyImageToClipboard(url: string): Promise<void> {
  const img = new Image();
  img.crossOrigin = "anonymous";
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("failed to decode image"));
    img.src = url;
  });
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth || 1;
  canvas.height = img.naturalHeight || 1;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas unavailable");
  ctx.drawImage(img, 0, 0);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("encode failed"))), "image/png");
  });
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}

const saveAs = (href: string, filename: string) => {
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
};

/** Saves the image to Downloads; returns the file name */
export async function downloadImage(url: string, name: string): Promise<string> {
  const filename = name || "image.png";
  if (url.startsWith("data:") || url.startsWith("blob:")) {
    saveAs(url, filename);
    return filename;
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const objUrl = URL.createObjectURL(await res.blob());
  saveAs(objUrl, filename);
  setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
  return filename;
}

/** Opens the image in its default app: the file itself when this Mac has it, else raw bytes; false when that failed. */
export async function openImageInApp(client: GookoClient, isLocal: boolean, image: { url: string; name: string; hostPath?: string }): Promise<boolean> {
  if (isLocal && image.hostPath && (await client.openLocalPath(image.hostPath))) return true;
  const res = await fetch(image.url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  return client.openMediaInApp(image.name || "image.png", bytes);
}
