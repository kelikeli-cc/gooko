// Single shared projection & one-way Pi prompt-rendering layer for user messages and attached files.
// ALL internal readers (`entry-projection`, `store-format`, `search`, `memory/{related,capture,dream,recall}`,
// `sessions/news`) read clean user text from `commands.command` (when `command_key` is present) instead of regex-parsing
// Pi's prompt text or `<!--gooko:files-->` trailers.
import { stripAssistantPrefix, stripCommandKeyMarker } from "../gooko/input-format.ts";
import type { GookoHome } from "../home.ts";
import type { FileObject, MessageQuote } from "../protocol.ts";
import { ATTACHMENT_ONLY_LINES } from "../shared/message-format.ts";
import { parseQuote } from "../shared/message-quote.ts";
import { materializeAttachmentForPi } from "./blobs.ts";

const ROUTINE_RUN_RE = /\n*<routine-run>\n[\s\S]*?\n<\/routine-run>/g;
/** What the model is told of a picture made to fit (src/agent/images.ts), and as Pi said it in older messages. */
const IMAGE_NOTE_RE = /\[Image(?: note:|: original) [^\]\n]*\]/g;

export const ATTACHMENT_ONLY_TEXT = {
  images: "See the attached images.",
  video: "See the attached video.",
  files: "See the attached files.",
} as const;

export interface CommandUserPayload {
  readonly message?: string;
  /** What the message replies to: beside the words, never in them. */
  readonly quote?: MessageQuote;
}

/** Extracts the clean user message stored inside `commands.command`. */
export function extractCommandUserPayload(commandJson: string | null | undefined): CommandUserPayload {
  if (!commandJson) return {};
  try {
    const parsed = JSON.parse(commandJson) as { message?: unknown; quote?: unknown };
    if (typeof parsed.message !== "string") return {};
    const quote = parseQuote(parsed.quote);
    return { message: parsed.message, ...(quote ? { quote } : {}) };
  } catch {
    return {};
  }
}

export interface ProjectUserTextOptions {
  readonly stripCommandKey?: boolean;
  readonly stripPeerPrefix?: boolean;
  readonly hasFiles?: boolean;
}

/**
 * Single clean-text projection for a user entry:
 * - When `commandMessage` is present (all command-bound entries, including all file-carrying inputs), uses it directly as the clean source of truth without inspecting Pi's raw prompt paths block.
 * - Otherwise cleans the raw Pi message text (plain-text owner chat with zero markers).
 */
export function projectUserText(rawJoined: string, commandMessage: string | undefined, opts?: ProjectUserTextOptions): string {
  let text = commandMessage !== undefined ? commandMessage : rawJoined;
  text = text.replace(ROUTINE_RUN_RE, "");
  // A command is kept without the marker: one in it is what the person wrote.
  if (opts?.stripCommandKey && commandMessage === undefined) text = stripCommandKeyMarker(text);
  if (opts?.stripPeerPrefix) text = stripAssistantPrefix(text);
  if (opts?.hasFiles) text = text.replace(IMAGE_NOTE_RE, "");
  const trimmed = text.trim();
  if (opts?.hasFiles && ATTACHMENT_ONLY_LINES.has(trimmed)) return "";
  return trimmed;
}

/**
 * One-way Pi prompt renderer for uploaded files: materializes writable `0600` APFS CoW clones under
 * `~/.gooko/sessions/<convId>/attachments/` and appends human/model-readable paths WITHOUT any `<!--gooko:files-->` footer.
 */
export function formatFilesForPiPrompt(
  home: Pick<GookoHome, "root" | "sessionsDir">,
  conversationId: string,
  text: string,
  files: readonly FileObject[],
): string {
  if (files.length === 0) return text;
  const images: { readonly file: FileObject; readonly path: string }[] = [];
  const nonImages: { readonly file: FileObject; readonly path: string }[] = [];

  for (const file of files) {
    const materialized = materializeAttachmentForPi(home, conversationId, file.id, file.name);
    if (!materialized) continue;
    const isRasterOrImage = file.mediaType.startsWith("image/");
    if (isRasterOrImage) images.push({ file, path: materialized });
    else nonImages.push({ file, path: materialized });
  }

  const readablePaths: string[] = [];
  if (nonImages.length > 0) {
    const describe = ({ file, path }: { readonly file: FileObject; readonly path: string }) => {
      const isVideo = file.mediaType.startsWith("video/");
      const dur = file.durationMs ? `, ${(file.durationMs / 1000).toFixed(1)} s` : "";
      const line = `- ${file.name} (${file.mediaType}, ${file.size} bytes${dur}): ${path}`;
      if (!isVideo) return line;
      const frames = file.frames ?? [];
      const seen = frames.length
        ? `its keyframes are attached as pictures, in time order, taken at ${frames.map((ms) => `${(ms / 1000).toFixed(1)} s`).join(", ")}`
        : "no keyframes could be taken";
      return `${line}\n- ${file.name}: a video; ${seen}. Audio is not included. To see another moment, run \`ffmpeg -ss <seconds> -i <path> -frames:v 1 <out>.jpg\` and read the picture.`;
    };
    readablePaths.push(`Attached files saved on host:\n${nonImages.map(describe).join("\n")}`);
  }
  if (images.length > 0) {
    readablePaths.push(`Attached images saved on host:\n${images.map(({ file, path }) => `- ${file.name}: ${path}`).join("\n")}`);
  }

  const base =
    text.trim() ||
    (images.length > 0
      ? ATTACHMENT_ONLY_TEXT.images
      : files.some((f) => f.mediaType.startsWith("video/"))
        ? ATTACHMENT_ONLY_TEXT.video
        : ATTACHMENT_ONLY_TEXT.files);

  return readablePaths.length > 0 ? `${base}\n\n${readablePaths.join("\n")}` : base;
}
