// Pictures made fit for the model: one format it reads, small enough, with a line saying what was changed
// (after pi-coding-agent's utils/image-process, MIT, which is not exported).
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { convertToPng, formatDimensionNote, resizeImage } from "@earendil-works/pi-coding-agent";

export interface ImageOptions {
  readonly resize: boolean;
  /** The model's own limits. */
  readonly limits?: Parameters<typeof resizeImage>[2];
}

const READABLE = new Map([
  ["image/png", "image/png"],
  ["image/jpeg", "image/jpeg"],
  ["image/jpg", "image/jpeg"],
  ["image/gif", "image/gif"],
  ["image/webp", "image/webp"],
]);

type Fitted = { image?: ImageContent; hints: string[] };

async function fitImage(original: ImageContent, options: ImageOptions): Promise<Fitted> {
  const type = original.mimeType.split(";")[0]!.trim().toLowerCase();
  const readable = READABLE.get(type);
  let { data } = original;
  let mimeType = readable;
  if (!mimeType) {
    const png = await convertToPng(data, type);
    if (!png) return { hints: ["[Image omitted: could not be converted to a supported inline image format.]"] };
    ({ data, mimeType } = png);
  }
  let note: string | undefined;
  if (options.resize) {
    const resized = await resizeImage(Buffer.from(data, "base64"), mimeType, options.limits);
    if (!resized) return { hints: ["[Image omitted: could not be resized below the inline image size limit.]"] };
    ({ data, mimeType } = resized);
    note = formatDimensionNote(resized);
  }
  const converted = !readable && type !== mimeType ? `[Image converted from ${type} to ${mimeType}.]` : undefined;
  return { image: { type: "image", data, mimeType }, hints: [converted, note].filter((hint) => hint !== undefined) };
}

/** A person's message: what was done to its pictures goes under its text. */
export async function fitPrompt(text: string, images: readonly ImageContent[], options: ImageOptions): Promise<(TextContent | ImageContent)[]> {
  const fitted: Fitted[] = [];
  for (const image of images) fitted.push(await fitImage(image, options));
  const hints = fitted.flatMap(({ hints }) => hints);
  return [{ type: "text", text: hints.length > 0 ? `${text}\n\n${hints.join("\n")}` : text }, ...fitted.flatMap(({ image }) => (image ? [image] : []))];
}

/** A tool's result: each note goes after its picture, and a picture that cannot be read stays as it is. */
export async function fitResult(content: readonly (TextContent | ImageContent)[], options: ImageOptions): Promise<(TextContent | ImageContent)[]> {
  const fitted: (TextContent | ImageContent)[] = [];
  for (const part of content) {
    if (part.type !== "image") {
      fitted.push(part);
      continue;
    }
    const { image, hints } = await fitImage(part, options);
    if (!image) fitted.push(part);
    else if (hints.length > 0) fitted.push(image, { type: "text", text: hints.join("\n") });
    else fitted.push(image.data === part.data ? part : image);
  }
  return fitted;
}
