// Remote directory listing dialog for linked host folders (`GET /v1/fs?kind=dir&path=`).
// Subdirectories navigate in place; files reuse `ChatFileChip` for preview and download.
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Spinner } from "@/components/ui/Spinner";
import { IconArrowCornerUpLeft, IconFolderOpen } from "@/icons/central";
import { radii } from "@/theme/tokens.stylex";
import { fileResolver } from "../files/resolver.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { sharedStyles } from "../theme/shared.styles.ts";
import { colors } from "../theme/tokens.stylex.ts";

export interface HostDirEntry {
  readonly name: string;
  readonly kind: "file" | "dir";
  readonly size: number;
  readonly mtimeMs: number;
  readonly mediaType: string;
}

interface HostDirListing {
  readonly path: string;
  readonly entries: readonly HostDirEntry[];
  readonly truncated: boolean;
}

async function fetchDir(path: string, signal: AbortSignal): Promise<HostDirListing> {
  const res = await fetch(fileResolver.fsUrl(path, "dir"), { signal });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    let msg = body || `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(body) as { error?: string };
      if (parsed.error) msg = parsed.error;
    } catch {}
    throw new Error(msg);
  }
  return (await res.json()) as HostDirListing;
}

export function HostDirDialog({
  rootPath,
  onClose,
  renderFile,
}: {
  rootPath: string;
  onClose: () => void;
  renderFile: (entry: HostDirEntry, fullPath: string) => ReactNode;
}) {
  const t = useT();
  const [stack, setStack] = useState<string[]>([rootPath]);
  const [listing, setListing] = useState<HostDirListing | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const currentPath = stack[stack.length - 1] ?? rootPath;
  const folderName = currentPath.replace(/\/+$/, "").split("/").pop() || currentPath;

  useEffect(() => {
    const ac = new AbortController();
    setListing(null);
    setLoading(true);
    setError(null);
    fetchDir(currentPath, ac.signal)
      .then((data) => {
        if (!ac.signal.aborted) setListing(data);
      })
      .catch((err) => {
        if (!ac.signal.aborted) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!ac.signal.aborted) setLoading(false);
      });
    return () => ac.abort();
  }, [currentPath]);

  const joinChild = (base: string, name: string) => (base.endsWith("/") ? `${base}${name}` : `${base}/${name}`);
  const activeListing = !loading && !error ? listing : null;

  return createPortal(
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={folderName}
      description={activeListing ? t("media.dirItemCount", { count: activeListing.entries.length }) : currentPath}
      size="lg"
      closeLabel={t("common.close")}
      footer={
        <div {...stylex.props(styles.foot)}>
          <span {...stylex.props(sharedStyles.mono, styles.path)} title={activeListing?.path ?? currentPath}>
            {activeListing?.path ?? currentPath}
          </span>
          {stack.length > 1 && (
            <Button size="sm" variant="secondary" icon={<Icon icon={IconArrowCornerUpLeft} size={14} />} onClick={() => setStack((prev) => prev.slice(0, -1))}>
              {t("media.dirUp")}
            </Button>
          )}
        </div>
      }
    >
      <div {...stylex.props(styles.body)}>
        {loading ? (
          <div {...stylex.props(styles.center)}>
            <Spinner size={18} />
          </div>
        ) : error ? (
          <div {...stylex.props(styles.error)}>{error}</div>
        ) : !listing || listing.entries.length === 0 ? (
          <div {...stylex.props(styles.empty)}>{t("media.dirEmpty")}</div>
        ) : (
          <div {...stylex.props(styles.list)}>
            {listing.entries.map((entry) => {
              const childPath = joinChild(listing.path, entry.name);
              if (entry.kind === "dir") {
                return (
                  <button key={entry.name} type="button" {...stylex.props(styles.dirRow)} onClick={() => setStack((prev) => [...prev, childPath])}>
                    <Icon icon={IconFolderOpen} size={14} className={stylex.props(styles.dirIcon).className} />
                    <span {...stylex.props(styles.dirName)}>{entry.name}</span>
                  </button>
                );
              }
              return (
                <div key={entry.name} {...stylex.props(styles.fileRow)}>
                  {renderFile(entry, childPath)}
                </div>
              );
            })}
            {listing.truncated && <div {...stylex.props(styles.truncated)}>{t("media.dirTruncated")}</div>}
          </div>
        )}
      </div>
    </Dialog>,
    document.body,
  );
}

const styles = stylex.create({
  body: {
    minWidth: 0,
  },
  center: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    paddingBlock: 32,
  },
  error: {
    paddingBlock: 16,
    fontSize: 13,
    color: colors.danger,
  },
  empty: {
    paddingBlock: 24,
    textAlign: "center",
    fontSize: 13,
    color: colors.muted,
  },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  dirRow: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    width: "100%",
    paddingBlock: 6,
    paddingInline: 10,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: {
      default: colors.tray,
      ":hover": colors.hover,
    },
    fontFamily: "inherit",
    fontSize: 13,
    color: colors.ink,
    textAlign: "left",
    transitionProperty: "background-color",
    transitionDuration: "120ms",
    transitionTimingFunction: "ease",
  },
  dirIcon: {
    flexShrink: 0,
    color: colors.muted,
  },
  dirName: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontWeight: 500,
  },
  fileRow: {
    display: "flex",
    alignItems: "center",
  },
  truncated: {
    paddingTop: 8,
    fontSize: 12,
    color: colors.muted,
  },
  foot: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    width: "100%",
  },
  path: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: 11,
    color: colors.muted,
  },
});
