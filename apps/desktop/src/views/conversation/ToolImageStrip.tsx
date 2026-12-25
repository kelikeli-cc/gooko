// Inline strip of tool screenshots. A burst of more than five shows four, the fourth dimmed under `+N` (the ones not
// shown); a click on it shows them all.
import * as stylex from "@stylexjs/stylex";
import { memo } from "react";
import { mediaStyles } from "@/components/media.styles";
import { overlay } from "@/theme/tokens.stylex";
import type { GookoClient } from "../../client.ts";
import { ChatImage } from "../../components/ChatImage.tsx";
import { useT } from "../../i18n.ts";
import type { ProcessImage } from "../../turnAssembly.ts";
import { usePersistedOpen } from "./expandState.tsx";

const IMAGE_STRIP_COLLAPSED_MAX = 4;

export const ToolImageStrip = memo(function ToolImageStrip({
  images,
  client,
  stateKey,
  xstyle,
}: {
  images: readonly ProcessImage[];
  client: GookoClient;
  stateKey?: string;
  xstyle?: stylex.StyleXStyles;
}) {
  const t = useT();
  const [expanded, setExpanded] = usePersistedOpen(stateKey);
  if (images.length === 0) return null;
  // Hiding a single picture saves no room: the `+1` would take its place.
  const hidden = expanded || images.length <= IMAGE_STRIP_COLLAPSED_MAX + 1 ? 0 : images.length - IMAGE_STRIP_COLLAPSED_MAX;
  const visible = hidden > 0 ? images.slice(0, IMAGE_STRIP_COLLAPSED_MAX) : images;
  const showAll = () => setExpanded(true);
  const moreLabel = t("media.showMoreImages", { count: hidden });
  return (
    <div {...stylex.props(mediaStyles.imgStrip, xstyle)}>
      {visible.map((img, index) => {
        const more = hidden > 0 && index === visible.length - 1;
        return (
          <ChatImage
            key={img.key}
            client={client}
            fileId={img.file.id}
            file={img.file}
            alt={img.file.name}
            size="strip"
            {...(more
              ? {
                  onOpen: showAll,
                  openLabel: moreLabel,
                  overlay: (
                    <span {...stylex.props(styles.more)} aria-hidden="true">
                      +{hidden}
                    </span>
                  ),
                  fallback: (
                    <button type="button" {...stylex.props(mediaStyles.imgMore)} onClick={showAll} aria-label={moreLabel}>
                      +{hidden}
                    </button>
                  ),
                }
              : {})}
          />
        );
      })}
    </div>
  );
});

const styles = stylex.create({
  more: {
    position: "absolute",
    inset: 0,
    display: "grid",
    placeItems: "center",
    // Over a picture: the same in both themes, like the video's play mark.
    backgroundColor: overlay.scrim,
    color: overlay.ink,
    fontSize: 20,
    fontWeight: 500,
    letterSpacing: "-0.01em",
    fontVariantNumeric: "tabular-nums",
    pointerEvents: "none",
  },
});
