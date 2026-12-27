// Rich hover preview card for external Markdown links (domain header, Open button, OG image/title/description).

import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import { type AnchorHTMLAttributes, type ReactNode, useCallback, useEffect, useState } from "react";
import { HoverCard } from "@/components/ui/HoverCard";
import { ContextMenu, type ContextMenuItem } from "@/components/ui/Menu";
import { Skeleton } from "@/components/ui/Skeleton";
import { toast } from "@/components/ui/Toaster";
import { IconArrowUpRight, IconEmail1, IconGlobe2, IconPlusMedium, IconSquareBehindSquare1 } from "@/icons/central";
import { colors, fontSize, lineHeight, motion, radii, typography } from "@/theme/tokens.stylex";
import type { LinkIconKind } from "../../../../src/shared/link-icons.ts";
import type { LinkPreview } from "../client.ts";
import { copyImageToClipboard } from "../files/fileSource.ts";
import { type t as TranslateFn, useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { useLinkPreviews } from "../linkPreviews.ts";
import { InlineMark, LinkBrandIcon } from "./LinkBrandIcon.tsx";

type Translator = typeof TranslateFn;

function copyLinkWithToast(href: string, t: Translator): void {
  void navigator.clipboard
    .writeText(href)
    .then(() => toast.success(t("common.linkCopied")))
    .catch(() => undefined);
}

/** The address of a `mailto:` link (no query), or undefined for any other link. */
export function mailtoAddress(href: string | undefined): string | undefined {
  const match = href?.trim().match(/^mailto:([^?#]+)/i);
  if (!match) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

export function copyEmailWithToast(address: string, t: Translator): void {
  void navigator.clipboard
    .writeText(address)
    .then(() => toast.success(t("common.emailCopied")))
    .catch(() => undefined);
}

/** Builds right-click context menu items for external links (and selected text) inside the main workspace. */
export function buildMainContextItems(target: HTMLElement, t: Translator, onSaveAsTask?: (text: string) => void): ContextMenuItem[] {
  const imageUrl = target.closest<HTMLElement>("[data-chat-image]")?.dataset.chatImage;
  if (imageUrl) {
    return [
      {
        label: t("media.copyImage"),
        icon: IconSquareBehindSquare1,
        onSelect: () => {
          copyImageToClipboard(imageUrl).then(
            () => toast.success(t("media.imageCopied")),
            (err: unknown) => toast.error(err instanceof Error ? err.message : String(err)),
          );
        },
      },
    ];
  }
  const anchor = target.closest<HTMLAnchorElement>("a[href]");
  const rawHref = anchor?.getAttribute("href")?.trim();
  const href = anchor?.href;
  const isExternal = Boolean(rawHref && href && /^(?:https?:|mailto:)/i.test(href));
  const selectedText = window.getSelection()?.toString() ?? "";
  const hasSelection = selectedText.trim().length > 0;

  if (isExternal && href) {
    const email = mailtoAddress(href);
    const items: ContextMenuItem[] = email
      ? [
          {
            label: t("common.copyEmail"),
            icon: IconSquareBehindSquare1,
            onSelect: () => copyEmailWithToast(email, t),
          },
          {
            label: t("common.writeEmail"),
            icon: IconEmail1,
            onSelect: () => {
              window.open(href, "_blank", "noopener,noreferrer");
            },
          },
        ]
      : [
          {
            label: t("common.copyLink"),
            icon: IconSquareBehindSquare1,
            onSelect: () => copyLinkWithToast(href, t),
          },
          {
            label: t("common.openInBrowser"),
            icon: IconArrowUpRight,
            onSelect: () => {
              window.open(href, "_blank", "noopener,noreferrer");
            },
          },
        ];
    if (hasSelection) {
      items.push({
        label: t("composer.copy"),
        icon: IconSquareBehindSquare1,
        divider: true,
        onSelect: () => {
          void navigator.clipboard.writeText(selectedText).catch(() => undefined);
        },
      });
      if (onSaveAsTask) {
        items.push({
          label: t("tasks.saveFromMessage"),
          icon: IconPlusMedium,
          onSelect: () => onSaveAsTask(selectedText.trim()),
        });
      }
    }
    return items;
  }

  if (hasSelection) {
    return [
      {
        label: t("composer.copy"),
        icon: IconSquareBehindSquare1,
        shortcut: "⌘C",
        onSelect: () => {
          void navigator.clipboard.writeText(selectedText).catch(() => undefined);
        },
      },
      ...(onSaveAsTask
        ? [
            {
              label: t("tasks.saveFromMessage"),
              icon: IconPlusMedium,
              onSelect: () => onSaveAsTask(selectedText.trim()),
            },
          ]
        : []),
    ];
  }

  return [];
}

// A preview is asked for again after half an hour, a missing one after five minutes; one unseen for half an hour goes.
const HIT_TTL_MS = 30 * 60 * 1000;
const MISS_TTL_MS = 5 * 60 * 1000;

function parseExternalHttpUrl(href?: string): { host: string; pathLabel: string } | null {
  if (!href) return null;
  try {
    const parsed = new URL(href);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const host = parsed.hostname.replace(/^www\./i, "");
    const rawPath = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    const decoded = safeDecode(rawPath);
    return { host, pathLabel: decoded && decoded !== "/" ? decoded : href };
  } catch {
    return null;
  }
}

function safeDecode(value: string): string {
  try {
    return decodeURI(value);
  } catch {
    return value;
  }
}

function LinkPreviewCardBody({ href, host, pathLabel, iconKind }: { href: string; host: string; pathLabel: string; iconKind?: LinkIconKind }) {
  const t = useT();
  const linkPreview = window.gooko?.linkPreview;
  const { data: preview = null, isLoading: loading } = useQuery({
    queryKey: ["link-preview", href],
    // A failed lookup counts as no preview.
    queryFn: async (): Promise<LinkPreview | null> => (await linkPreview?.(href).catch(() => null)) ?? null,
    enabled: Boolean(linkPreview),
    staleTime: (query) => (query.state.data ? HIT_TTL_MS : MISS_TTL_MS),
    gcTime: HIT_TTL_MS,
  });
  const [imgFailed, setImgFailed] = useState(false);
  const [faviconFailed, setFaviconFailed] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: href is the trigger: another link's images may load
  useEffect(() => {
    setImgFailed(false);
    setFaviconFailed(false);
  }, [href]);

  const showFavicon = Boolean(preview?.favicon && !faviconFailed);
  const showImage = Boolean(preview?.image && !imgFailed);
  const buildCardContextItems = useCallback(
    (): ContextMenuItem[] => [
      {
        label: t("common.copyLink"),
        icon: IconSquareBehindSquare1,
        onSelect: () => copyLinkWithToast(href, t),
      },
      {
        label: t("common.openInBrowser"),
        icon: IconArrowUpRight,
        onSelect: () => {
          window.open(href, "_blank", "noopener,noreferrer");
        },
      },
    ],
    [href, t],
  );

  return (
    <ContextMenu aria-label={host} items={buildCardContextItems}>
      <div {...stylex.props(styles.root)}>
        <div {...stylex.props(styles.head)}>
          <span {...stylex.props(styles.site)}>
            {showFavicon ? (
              <img src={preview!.favicon} alt="" {...stylex.props(styles.favicon)} onError={() => setFaviconFailed(true)} />
            ) : iconKind ? (
              <LinkBrandIcon kind={iconKind} medium className={stylex.props(styles.brand).className} />
            ) : (
              <Icon icon={IconGlobe2} className={stylex.props(styles.globe).className} />
            )}
            <span {...stylex.props(styles.host)}>{preview?.host || host}</span>
          </span>
          <a href={href} target="_blank" rel="noopener noreferrer" {...stylex.props(styles.open)}>
            <span>{t("nav.open")}</span>
            <Icon icon={IconArrowUpRight} size={12} />
          </a>
        </div>
        {showImage && (
          <div {...stylex.props(styles.media)}>
            <img src={preview!.image} alt="" loading="lazy" {...stylex.props(styles.mediaImg)} onError={() => setImgFailed(true)} />
          </div>
        )}
        <div {...stylex.props(styles.body)}>
          {loading ? (
            <div {...stylex.props(styles.skeleton)}>
              <Skeleton width="78%" height={13} />
              <Skeleton width="92%" height={11} />
            </div>
          ) : preview?.title || preview?.description ? (
            <>
              {preview.title && <div {...stylex.props(styles.title)}>{preview.title}</div>}
              {preview.description && <div {...stylex.props(styles.desc)}>{preview.description}</div>}
            </>
          ) : (
            <div {...stylex.props(styles.url)}>{pathLabel}</div>
          )}
        </div>
      </div>
    </ContextMenu>
  );
}

export function LinkHoverPreview({
  href,
  iconKind,
  children,
  ...rest
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "children"> & {
  href?: string;
  iconKind?: LinkIconKind;
  children?: ReactNode;
}) {
  const info = parseExternalHttpUrl(href);
  const [opened, setOpened] = useState(false);
  // Off: a plain link, so hovering never fetches the page.
  const previews = useLinkPreviews();

  const link = (
    <a href={href} target="_blank" rel="noopener noreferrer" {...rest}>
      {iconKind ? (
        <InlineMark>
          <LinkBrandIcon kind={iconKind} />
        </InlineMark>
      ) : null}
      {children}
    </a>
  );

  if (!info || !href || !previews) return link;

  return (
    <HoverCard
      side="bottom"
      align="start"
      offset={8}
      openDelay={380}
      closeDelay={200}
      width={312}
      xstyle={styles.card}
      onOpenChange={(next) => {
        if (next) setOpened(true);
      }}
      content={opened ? <LinkPreviewCardBody href={href} host={info.host} pathLabel={info.pathLabel} iconKind={iconKind} /> : <span />}
    >
      {link}
    </HoverCard>
  );
}

const styles = stylex.create({
  card: {
    padding: 0,
    borderRadius: radii.lg,
    overflow: "hidden",
  },
  root: {
    display: "flex",
    flexDirection: "column",
  },
  head: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingBlock: 8,
    paddingInline: 12,
    backgroundColor: colors.tray,
    borderBottomWidth: 0.5,
    borderBottomStyle: "solid",
    borderBottomColor: colors.line,
  },
  site: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
  },
  favicon: {
    width: 16,
    height: 16,
    borderRadius: 3,
    flexShrink: 0,
    objectFit: "contain",
  },
  brand: {
    width: 16,
    height: 16,
    flexShrink: 0,
  },
  globe: {
    flexShrink: 0,
    color: colors.muted,
  },
  host: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    fontWeight: 500,
    color: colors.text,
  },
  open: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    fontWeight: 500,
    color: colors.ink,
    textDecoration: "none",
    opacity: {
      default: 1,
      ":hover": 0.72,
    },
    transitionProperty: "opacity",
    transitionDuration: motion.fast,
    transitionTimingFunction: "ease",
  },
  media: {
    width: "100%",
    maxHeight: 156,
    overflow: "hidden",
    backgroundColor: colors.tray,
    borderBottomWidth: 0.5,
    borderBottomStyle: "solid",
    borderBottomColor: colors.line,
  },
  mediaImg: {
    display: "block",
    width: "100%",
    maxHeight: 156,
    objectFit: "cover",
  },
  body: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
    paddingBlock: 10,
    paddingInline: 12,
  },
  skeleton: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    paddingBlock: 2,
    paddingInline: 0,
  },
  title: {
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    fontWeight: 500,
    color: colors.strong,
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
  },
  desc: {
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
  },
  url: {
    fontFamily: typography.mono,
    fontSize: fontSize.code,
    lineHeight: lineHeight.code,
    color: colors.muted,
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
    overflowWrap: "anywhere",
  },
});
