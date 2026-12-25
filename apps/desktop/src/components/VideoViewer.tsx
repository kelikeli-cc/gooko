// The dark full-window video player: plays over `gooko-file://` with range requests, so a long video starts at once.
// Its controls stand below the picture (VideoControls), as the image viewer's do, so they never cover what it shows; only
// in full screen do they lie on it. Where Chromium has no decoder for it, the player says so and the other apps are one
// click away.
import { Dialog } from "@base-ui/react/dialog";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { away } from "@/components/ui/floating";
import { ContextMenu } from "@/components/ui/Menu";
import { Spinner } from "@/components/ui/Spinner";
import { sx } from "@/components/ui/sx";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconCrossMedium } from "@/icons/central";
import { type GookoClient, useClient } from "../client.ts";
import { type FileSource, sourceUrls } from "../files/fileSource.ts";
import { useFileActions } from "../files/useFileActions.tsx";
import { formatBytes } from "../format.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { layout, motion, overlay, radii } from "../theme/tokens.stylex.ts";
import { lightboxStyles } from "./ImageLightbox.styles.ts";
import { isPlatformCloseChord, useMediaOverlay } from "./mediaOverlay.ts";
import { chromeProps, onChrome, useIdleChrome } from "./useIdleChrome.ts";
import { VideoControls } from "./VideoControls.tsx";
import { pressVideoKey, togglePlay, useVideoState } from "./videoPlayback.ts";

const onFullScreen = (changed: () => void) => {
  document.addEventListener("fullscreenchange", changed);
  return () => document.removeEventListener("fullscreenchange", changed);
};

/** The whole page goes full screen, not the video: menus and tooltips are layers of the page, and would not show. */
function toggleFullScreen(): void {
  const done = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
  done.catch(() => undefined);
}

export function VideoViewer({ client, source, onClose }: { client: GookoClient; source: FileSource; onClose: () => void }) {
  const t = useT();
  const connStatus = useClient(client, () => client.status);
  const actions = useFileActions(client, source);
  const urls = useMemo(() => sourceUrls(source), [source]);
  /** Which address is tried: the live file, then the kept copy; past the last one none played. */
  const [at, setAt] = useState(0);
  const [retryNonce, setRetryNonce] = useState(0);
  const [open, setOpen] = useState(true);
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const tabbed = useRef(false);
  const caption = source.name;
  const address = urls[at];
  const url = address && retryNonce > 0 ? `${address}${address.includes("?") ? "&" : "?"}r=${retryNonce}` : address;
  const state = useVideoState(video);
  const fullScreen = useSyncExternalStore(onFullScreen, () => document.fullscreenElement !== null);
  const { shown, wake, hold } = useIdleChrome();
  // Still, there is time to look for the controls; playing, they are in the way.
  const chromeShown = open && (shown || state.paused || !url);
  const close = () => {
    video?.pause();
    if (document.fullscreenElement) toggleFullScreen();
    setOpen(false);
  };
  useMediaOverlay(open, close);
  // Closed from outside (disconnected, say), it does not leave the window in full screen.
  useEffect(
    () => () => {
      if (document.fullscreenElement) toggleFullScreen();
    },
    [],
  );

  const prevConnStatusRef = useRef(connStatus);
  useEffect(() => {
    const prev = prevConnStatusRef.current;
    prevConnStatusRef.current = connStatus;
    if (prev !== "connected" && connStatus === "connected" && !address) {
      setAt(0);
      setRetryNonce((n) => n + 1);
    }
  }, [connStatus, address]);

  const onMenuOpenChange = (next: boolean) => {
    hold(next);
    actions.onMenuOpenChange(next);
  };
  const meta = [state.width ? `${state.width} × ${state.height}` : undefined, source.size ? formatBytes(source.size) : undefined].filter(Boolean).join(" · ");

  // Base UI keeps the focus inside, hides the rest from screen readers, locks the scroll and gives the focus back.
  // `data-modal`: focusTrap.ts `modalIsOpen()`.
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && close()} onOpenChangeComplete={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Popup
          ref={popupRef}
          data-modal=""
          aria-label={caption}
          initialFocus={popupRef}
          className={(s) => sx(lightboxStyles.backdrop, styles.backdrop, fullScreen && styles.backdropFull, away(s) && styles.away)}
          onPointerMove={(e) => wake(onChrome(e.target))}
          onPointerDownCapture={() => {
            tabbed.current = false;
          }}
          onKeyDownCapture={(e) => {
            // The menus, portaled from here, have their own keys.
            if (!e.currentTarget.contains(e.target as Node)) return;
            wake();
            const taken = () => {
              e.preventDefault();
              e.stopPropagation();
            };
            if (isPlatformCloseChord(e)) {
              taken();
              return close();
            }
            // Escape is taken here because Base UI would spend the first on the focused button's tooltip.
            if (e.key === "Escape") {
              taken();
              return fullScreen ? toggleFullScreen() : close();
            }
            if (!video || e.metaKey || e.ctrlKey || e.altKey) return;
            if (e.key === "Tab") tabbed.current = true;
            // Reached with Tab, a button is pressed with Space as anywhere; clicked (or given the focus back by its menu),
            // it leaves Space to the video.
            if (e.key === " " && tabbed.current && e.target instanceof HTMLButtonElement) return;
            if (e.key.toLowerCase() === "f") {
              taken();
              if (!e.repeat) toggleFullScreen();
            } else if (pressVideoKey(video, e.key, e.repeat)) taken();
          }}
        >
          <div
            {...stylex.props(lightboxStyles.stage, fullScreen && styles.stageFull, !chromeShown && styles.stageIdle)}
            onPointerDown={(e) => {
              if (e.target === e.currentTarget && !fullScreen) close();
            }}
          >
            {url ? (
              <ContextMenu aria-label={caption} items={actions.items} onOpenChange={onMenuOpenChange}>
                <video
                  key={url}
                  ref={setVideo}
                  src={url}
                  autoPlay
                  playsInline
                  {...stylex.props(styles.video, !state.width && styles.videoLoading, fullScreen && styles.videoFull)}
                  onClick={(e) => togglePlay(e.currentTarget)}
                  onDoubleClick={toggleFullScreen}
                  onError={() => setAt((n) => n + 1)}
                />
              </ContextMenu>
            ) : (
              <div {...stylex.props(styles.failed)} role="status">
                {t("media.playFailed")}
              </div>
            )}
            {url && state.waiting && (
              <span {...stylex.props(styles.waiting)}>
                <Spinner size={28} label={t("chat.loading")} />
              </span>
            )}
          </div>

          <Tooltip content={t("common.close")} shortcut="Esc · ⌘W" side="bottom">
            <button
              type="button"
              {...stylex.props(lightboxStyles.close, !chromeShown && (fullScreen ? lightboxStyles.closeExiting : lightboxStyles.closeQuiet))}
              aria-label={t("common.close")}
              onClick={close}
              {...chromeProps}
            >
              <Icon icon={IconCrossMedium} />
            </button>
          </Tooltip>

          <div {...stylex.props(lightboxStyles.chrome, !chromeShown && lightboxStyles.chromeHidden)} {...chromeProps}>
            <div {...stylex.props(lightboxStyles.caption)}>
              <span {...stylex.props(lightboxStyles.captionName)}>{caption}</span>
            </div>
            <div {...stylex.props(lightboxStyles.dock)}>
              <VideoControls
                name={caption}
                video={url ? video : null}
                state={state}
                shown={chromeShown}
                fullScreen={fullScreen}
                onToggleFullScreen={toggleFullScreen}
                facts={meta}
                moreItems={actions.moreItems}
                onMenuOpenChange={onMenuOpenChange}
              />
            </div>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const appear = stylex.keyframes({ from: { opacity: 0 } });

const styles = stylex.create({
  backdrop: {
    animationName: appear,
    animationDuration: motion.base,
    transitionProperty: "opacity",
    transitionDuration: motion.base,
  },
  backdropFull: { backgroundColor: overlay.stage, backdropFilter: "none" },
  away: { opacity: 0, pointerEvents: "none" },
  stageFull: { paddingTop: 0, paddingRight: 0, paddingBottom: 0, paddingLeft: 0 },
  stageIdle: { cursor: "none" },
  video: {
    display: "block",
    maxWidth: "90vw",
    maxHeight: "calc(100vh - 138px)",
    borderRadius: radii.xs,
    transitionProperty: "opacity, transform",
    transitionDuration: motion.panel,
    transitionTimingFunction: layout.ease,
  },
  /** Until its size is known the browser gives it one of its own. */
  videoLoading: { opacity: 0, transform: "scale(0.96)" },
  videoFull: { width: "100vw", height: "100vh", maxWidth: "none", maxHeight: "none", borderRadius: 0, objectFit: "contain" },
  waiting: {
    position: "absolute",
    display: "grid",
    color: overlay.ink,
    pointerEvents: "none",
    // Most start at once: nothing flashes then.
    animationName: appear,
    animationDuration: motion.base,
    animationDelay: "300ms",
    animationFillMode: "backwards",
  },
  failed: {
    fontSize: 13,
    color: overlay.inkMuted,
  },
});
