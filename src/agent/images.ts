// Pictures made fit for the model by pi-durable, before they are stored: a format it reads, upright and small enough, or
// left out when nothing can read them. What was done is said in words beside them.
import type { ImageContent, Model, TextContent } from "@earendil-works/pi-ai";
import type { SettingsManager } from "@earendil-works/pi-coding-agent";
import { fitImages } from "@earendil-works/pi-durable/images/fit";
import { createNodePiImages } from "@earendil-works/pi-durable/images/pi-images/node";
import { type ImageLimits, imageLimits } from "@earendil-works/pi-durable/tools";

type Content = (TextContent | ImageContent)[];

/** In a thread of its own, which starts with the first picture and ends when none has come for a while. */
const processor = await createNodePiImages();

/** The largest side a processor can be asked for: no limit at all. */
const ANY_SIDE = 2 ** 31 - 1;

interface For {
  readonly model: Model<string> | undefined;
  readonly settings: Pick<SettingsManager, "getImageAutoResize">;
}

/** The model's own limits; with the settings against it only the format matters. */
const limitsFor = ({ model, settings }: For): ImageLimits =>
  settings.getImageAutoResize() ? imageLimits(model) : { maxWidth: ANY_SIDE, maxHeight: ANY_SIDE, maxBytes: Number.POSITIVE_INFINITY };

async function fit(content: Readonly<Content>, to: For): Promise<{ content: Content; notes: string }> {
  const fitted = await fitImages(content, limitsFor(to), processor);
  if (fitted.kind === "unchanged") return { content: [...content], notes: "" };
  // `IMAGE_NOTE_RE` (src/files/user-entry.ts) knows them by these brackets.
  return { content: fitted.content, notes: fitted.notes.map((note) => `[Image note: ${note}]`).join("\n") };
}

/** A person's message: what was done to its pictures goes under its text. */
export async function fitPrompt(text: string, images: readonly ImageContent[], to: For): Promise<Content> {
  const { content, notes } = await fit(images, to);
  return [{ type: "text", text: notes ? `${text}\n\n${notes}` : text }, ...content];
}

/** A tool's result: what was done goes at its end. */
export async function fitResult(result: Readonly<Content>, to: For): Promise<Content> {
  const { content, notes } = await fit(result, to);
  return notes ? [...content, { type: "text", text: notes }] : content;
}
