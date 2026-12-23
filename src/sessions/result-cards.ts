// What the person reads of a run its assistant was told about: the run's last reply (rewritten to `gooko://files/<id>`)
// and its screenshots, taken from the session (or delegated assistant) itself when the notes are handed over.
// It rides in the notes message's details, which the model never sees, so the assistant does not have to say it all again.

import { cutUriSafe } from "../entry-projection-fit.ts";
import { parseGookoFileUri, parseGookoFsUri, rewriteMarkdownTargets } from "../files/markdown-rewrite.ts";
import { toFileObject } from "../files/types.ts";
import { formatSettledOutcome, lastAssistantFromEntries } from "../gooko/helpers.ts";
import { say } from "../local-text.ts";
import type { FileObject, RunResultCard } from "../protocol.ts";
import { clientUiLanguage } from "../reply-language.ts";
import { stripGookoComments } from "../shared/gooko-comments.ts";
import { isRenderableInlineImageMime } from "../shared/media-type.ts";
import type { ConversationRow, RunNoteDetails, Store } from "../store.ts";

/**
 * What a session's or delegated assistant's run that just ended reports to its assistant: the outcome in words (only
 * this run's reply: an older one would read as new) and where the person's card finds the run again.
 */
export function settledReport(
  store: Store,
  row: ConversationRow,
  run: { readonly fromSeq: number; readonly aborted: boolean; readonly exited?: boolean },
  manualAbort: boolean,
  kind: RunNoteDetails["kind"],
  pendingSecret?: { readonly name: string; readonly label?: string },
) {
  const recent = store.entries(row.id, 30);
  const last = lastAssistantFromEntries(recent, run.fromSeq);
  const pendingQuestions = store.attention.questionSummaries(row.id);
  const openSecret = pendingSecret ?? store.attention.firstOpenSecret(row.id);
  const hasPendingUpdate = store.attention.openKinds(row.id).includes("update");
  const outcome = formatSettledOutcome({
    exited: run.exited,
    aborted: run.aborted,
    manualAbort,
    last,
    pendingQuestions,
    pendingSecret: openSecret,
    normalLabel: kind === "assistant" ? "finished the delegated task" : "stopped",
  });
  const secretLabel = openSecret?.label || openSecret?.name;
  const lang = clientUiLanguage(store, row.userId);
  const cardQuestions =
    pendingQuestions.length > 0
      ? pendingQuestions
      : hasPendingUpdate
        ? [say(lang, "Confirm server update", "确认服务端更新")]
        : secretLabel
          ? [say(lang, `Authorize secret “${secretLabel}”`, `授权密钥「${secretLabel}」`)]
          : [];
  const details: RunNoteDetails = {
    kind,
    conversationId: row.id,
    title: row.title,
    state: outcome.state,
    fromSeq: run.fromSeq,
    toSeq: store.lastSeq(row.id),
    ...(cardQuestions.length ? { questions: cardQuestions } : {}),
  };
  return { ...outcome, last, pendingQuestions, pendingSecret: openSecret, details };
}

/** A reply longer than this is cut on the card; the conversation has all of it. */
const MAX_REPLY = 8000;
/** Screenshots a card shows at most: the newest. */
const MAX_IMAGES = 6;
/** Entries of the run read back for its reply and pictures (its newest). */
const MAX_ENTRIES = 400;

const roleOf = (entry: unknown): string | undefined => {
  const rec = entry as { type?: string; message?: { role?: string } } | null;
  return rec?.type === "message" ? rec.message?.role : undefined;
};

/** The card for one run, or nothing when the run left nothing to read (no reply and no question). */
export function runResultCard(store: Store, details: RunNoteDetails, at: number): RunResultCard | undefined {
  const rows = store.entries(details.conversationId, MAX_ENTRIES, details.toSeq + 1).filter((row) => row.seq > details.fromSeq);
  const last = lastAssistantFromEntries(rows, details.fromSeq);
  const replyEntry = last?.text ? rows.findLast((row) => roleOf(row.entry) === "assistant")?.entryId : undefined;
  const rawReply = stripGookoComments(last?.text ?? "", { unclosed: true }).trim();
  if (!rawReply && !details.questions?.length) return undefined;

  const refsByEntry = store.files.entryRefs(
    details.conversationId,
    rows.map((row) => row.entryId),
  );

  // Rewrite the reply's archived local targets to canonical `gooko://files/<id>` URIs using its stored `file_refs`.
  const replyRefs = replyEntry ? (refsByEntry.get(replyEntry) ?? []) : [];
  const replyByTarget = new Map<string, FileObject>();
  const replyDirByTarget = new Map<string, string>();
  for (const ref of replyRefs) {
    if (!ref.target) continue;
    if (ref.role === "markdown_dir" && ref.sourcePath) {
      replyDirByTarget.set(ref.target, ref.sourcePath);
    } else {
      const f = toFileObject(ref);
      if (f && !replyByTarget.has(ref.target)) replyByTarget.set(ref.target, f);
    }
  }

  const convUserId = store.conversation(details.conversationId)?.userId;
  const isMediaType = (mime: string) => mime.startsWith("image/") || mime.startsWith("video/");
  const rewritten = rewriteMarkdownTargets(rawReply, (hit) => {
    if (hit.isGookoScheme) {
      const fileUri = parseGookoFileUri(hit.target);
      if (fileUri && convUserId) {
        const owned = store.files.ownedMeta(convUserId, fileUri.id);
        if (!owned) return { kind: "drop" };
        if (hit.role === "markdown_media" && !isMediaType(owned.mediaType)) return { kind: "drop" };
        return {
          kind: "file",
          file: {
            id: owned.file.id,
            name: owned.name,
            mediaType: owned.mediaType,
            size: owned.file.size,
            ...(owned.file.width && owned.file.height ? { width: owned.file.width, height: owned.file.height } : {}),
            ...(owned.file.durationMs ? { durationMs: owned.file.durationMs } : {}),
            ...(owned.file.frames?.length ? { frames: owned.file.frames } : {}),
          },
          fragment: fileUri.fragment,
        };
      }
      const fsUri = parseGookoFsUri(hit.target);
      if (fsUri) {
        const f = replyByTarget.get(hit.target);
        if (f && (hit.role !== "markdown_media" || isMediaType(f.mediaType))) return { kind: "file", file: f, fragment: fsUri.fragment };
        const dir = replyDirByTarget.get(hit.target);
        if (dir && hit.role === "markdown_file") return { kind: "dir", realPath: dir };
      }
      return { kind: "drop" };
    }
    const f = replyByTarget.get(hit.target);
    if (f && (hit.role !== "markdown_media" || isMediaType(f.mediaType))) return { kind: "file", file: f };
    const dir = replyDirByTarget.get(hit.target);
    if (dir && hit.role === "markdown_file") return { kind: "dir", realPath: dir };
    return undefined;
  });

  // Truncate reply FIRST (surrogate-safe & URI-safe), then prune embedded files so images cut off past MAX_REPLY can still show in galleryIds.
  const truncated = cutUriSafe(rewritten.text, MAX_REPLY);
  const cut = truncated.cut;
  const reply = cut ? `${truncated.text.trimEnd()}…` : truncated.text;

  const files: Record<string, FileObject> = {};
  for (const [fid, f] of Object.entries(rewritten.files)) {
    if (reply.includes(`gooko://files/${fid}`)) files[fid] = f;
  }
  const embeddedFileIds = rewritten.embeddedFileIds.filter((fid) => Boolean(files[fid]));
  const shown = new Set<string>(embeddedFileIds);
  const galleryOrder: string[] = [];
  const addGallery = (file: FileObject) => {
    if (shown.has(file.id)) return;
    const idx = galleryOrder.indexOf(file.id);
    if (idx !== -1) galleryOrder.splice(idx, 1);
    galleryOrder.push(file.id);
    files[file.id] = file;
  };

  for (const row of rows) {
    if (roleOf(row.entry) !== "toolResult") continue;
    for (const ref of refsByEntry.get(row.entryId) ?? []) {
      if (ref.role !== "tool_inline" && ref.role !== "tool_path") continue;
      const f = toFileObject(ref);
      if (f && isRenderableInlineImageMime(f.mediaType)) {
        addGallery(f);
      }
    }
  }

  const galleryIds = galleryOrder.slice(-MAX_IMAGES);
  // Prune any gallery files dropped beyond MAX_IMAGES if not referenced by reply.
  const keepSet = new Set<string>([...Object.keys(files).filter((id) => reply.includes(`gooko://files/${id}`)), ...galleryIds]);
  for (const key of Object.keys(files)) {
    if (!keepSet.has(key)) delete files[key];
  }
  return {
    kind: details.kind,
    conversationId: details.conversationId,
    title: details.title,
    state: details.state,
    at,
    reply,
    ...(cut ? { cut: true } : {}),
    ...(Object.keys(files).length ? { files } : {}),
    ...(embeddedFileIds.length ? { embeddedFileIds } : {}),
    ...(galleryIds.length ? { galleryIds } : {}),
    ...(details.questions?.length ? { questions: details.questions } : {}),
  };
}
