// What the owner attached to a message, above its bubble: raster pictures, videos (poster, plays in the app) and
// files (including user-uploaded SVGs as non-inline chips).
import * as stylex from "@stylexjs/stylex";
import { ChatFileChip } from "@/components/ChatFileChip";
import { ChatImage } from "@/components/ChatImage";
import { ChatVideo } from "@/components/ChatVideo";
import { mediaStyles } from "@/components/media.styles";
import type { FileObject, GookoClient } from "../../client.ts";
import { isRenderableInlineImageMime, isVideoMime } from "../../files/resolver.ts";

export function UserAttachments({ client, files }: { client: GookoClient; files: readonly FileObject[] }) {
  const imageFiles = files.filter((f) => isRenderableInlineImageMime(f.mediaType));
  const otherFiles = files.filter((f) => !isRenderableInlineImageMime(f.mediaType));
  return (
    <div {...stylex.props(mediaStyles.userAttachments)}>
      {imageFiles.map((f, idx) => (
        <ChatImage key={`${f.id}-${idx}`} client={client} fileId={f.id} file={f} alt={f.name} size="strip" />
      ))}
      {otherFiles.map((f, idx) =>
        isVideoMime(f.mediaType) ? (
          <ChatVideo
            key={`${f.id}-${idx}`}
            client={client}
            fileId={f.id}
            name={f.name}
            durationMs={f.durationMs}
            width={f.width}
            height={f.height}
            size="strip"
          />
        ) : (
          <ChatFileChip key={`${f.id}-${idx}`} client={client} file={f} variant="chip" />
        ),
      )}
    </div>
  );
}
