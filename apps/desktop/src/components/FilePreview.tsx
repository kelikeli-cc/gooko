// The preview dialog of a file that is not a picture or a video: Markdown, SVG and tables drawn (with their source one
// click away), code and text colored, sound playable, and for the rest what it is and what can open it.
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/Button";
import { CodeBlock } from "@/components/ui/CodeBlock";
import { Dialog } from "@/components/ui/Dialog";
import { DropdownMenu, type MenuItem } from "@/components/ui/Menu";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { IconArrowDownWall, IconChevronDownMedium } from "@/icons/central";
import type { GookoClient } from "../client.ts";
import { delimiterOf, parseDelimited } from "../files/delimited.ts";
import { extensionLabel, type FileSource, firstLines, MAX_TEXT_LINES, markdownStart, sourceUrls } from "../files/fileSource.ts";
import type { PreviewedFile } from "../files/previewStore.ts";
import { useFileActions } from "../files/useFileActions.tsx";
import { formatBytes } from "../format.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { sharedStyles } from "../theme/shared.styles.ts";
import { colors, radii } from "../theme/tokens.stylex.ts";
import { CopyButton } from "./CopyButton.tsx";
import { FileMark } from "./LinkBrandIcon.tsx";
import { Markdown } from "./Markdown.tsx";

const MAX_TABLE_ROWS = 500;
/** An export with hundreds of columns would be tens of thousands of cells, drawn at once. */
const MAX_TABLE_COLUMNS = 60;

export function FilePreview({ client, source, file, onClose }: { client: GookoClient; source: FileSource; file: PreviewedFile; onClose: () => void }) {
  const t = useT();
  const actions = useFileActions(client, source);
  const [asSource, setAsSource] = useState(false);
  const { kind, text } = file;
  const drawn = text !== undefined && (kind === "markdown" || kind === "svg" || kind === "table");
  const size = file.size ?? source.size;
  const facts = [extensionLabel(source.name), size ? formatBytes(size) : undefined, file.copy ? t("media.fileKeptCopy") : undefined].filter(Boolean);
  const where = source.path ?? source.name;
  // The menu's ways to open it, in one list; downloading has its own button, and the path a copy button.
  const openItems = actions
    .items()
    .filter((item) => item.kind !== "download" && item.kind !== "copyPath")
    .flatMap((item): MenuItem[] => item.items?.map((app, i) => ({ ...app, divider: i === 0 })) ?? [item]);

  let body: ReactNode;
  let cutNote = file.cutAt === undefined ? undefined : t("media.previewCut", { size: formatBytes(file.cutAt) });
  if (text !== undefined && drawn && !asSource) {
    if (kind === "svg") body = <SvgPicture text={text} name={source.name} />;
    else if (kind === "table") body = <TablePreview text={text} name={source.name} />;
    else {
      const start = markdownStart(text);
      if (start.cut) cutNote = t("media.markdownCut");
      body = (
        <Markdown client={client} document>
          {start.text}
        </Markdown>
      );
    }
  } else if (text !== undefined) {
    const start = firstLines(text, MAX_TEXT_LINES);
    if (start.cut) cutNote = t("media.linesCut", { count: MAX_TEXT_LINES });
    body = <CodeBlock code={start.text} filename={source.name} language={extensionLabel(source.name)?.toLowerCase()} showLineNumbers />;
  } else if (kind === "audio") {
    body = <AudioPreview source={source} />;
  } else {
    body = (
      <div {...stylex.props(styles.card)}>
        <FileMark name={source.name} size={56} />
        <span {...stylex.props(styles.cardText)}>{t(file.tooLarge ? "media.imageTooLarge" : "media.noPreview")}</span>
      </div>
    );
  }

  return createPortal(
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={source.name}
      description={facts.join(" · ")}
      size="lg"
      closeLabel={t("common.close")}
      footer={
        <div {...stylex.props(styles.foot)}>
          <span {...stylex.props(sharedStyles.mono, styles.path)} title={where}>
            {where}
          </span>
          {source.path && <CopyButton value={source.path} label={t("media.copyPath")} />}
          <div {...stylex.props(styles.actions)}>
            {openItems.length > 0 && (
              <DropdownMenu
                align="end"
                side="top"
                aria-label={t("media.openWith")}
                items={openItems}
                onOpenChange={actions.onMenuOpenChange}
                trigger={({ triggerProps }) => (
                  <Button {...triggerProps} variant="secondary" iconRight={<Icon icon={IconChevronDownMedium} size={14} />}>
                    {t("media.openWith")}
                  </Button>
                )}
              />
            )}
            <Button variant="secondary" icon={<Icon icon={IconArrowDownWall} size={14} />} onClick={() => void actions.run("download")}>
              {t("media.downloadFile")}
            </Button>
          </div>
        </div>
      }
    >
      <div {...stylex.props(styles.body)}>
        {drawn && (
          <SegmentedControl
            size="sm"
            kind="tabs"
            xstyle={styles.views}
            aria-label={source.name}
            value={asSource ? "source" : "drawn"}
            onChange={(next) => setAsSource(next === "source")}
            options={[
              { value: "drawn", label: kind === "table" ? t("media.table") : t("media.preview") },
              { value: "source", label: t("media.viewSource") },
            ]}
          />
        )}
        {body}
        {cutNote && <p {...stylex.props(styles.note)}>{cutNote}</p>}
      </div>
    </Dialog>,
    document.body,
  );
}

/** Drawn as a picture, where a browser runs no script of the file's and loads nothing it links to. */
function SvgPicture({ text, name }: { text: string; name: string }) {
  const url = useMemo(() => URL.createObjectURL(new Blob([text], { type: "image/svg+xml" })), [text]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return (
    <div {...stylex.props(styles.picture)}>
      <img src={url} alt={name} {...stylex.props(styles.svg)} />
    </div>
  );
}

function AudioPreview({ source }: { source: FileSource }) {
  const t = useT();
  const urls = useMemo(() => sourceUrls(source), [source]);
  const [at, setAt] = useState(0);
  const url = urls[at];
  return (
    <div {...stylex.props(styles.card)}>
      <FileMark name={source.name} size={56} />
      {url ? (
        <audio key={url} src={url} controls autoPlay {...stylex.props(styles.audio)} onError={() => setAt((n) => n + 1)} />
      ) : (
        <span {...stylex.props(styles.cardText)}>{t("media.playFailed")}</span>
      )}
    </div>
  );
}

const NUMBER = /^[-+]?[¥$€£]?\d[\d,]*(?:\.\d+)?%?$/;

function TablePreview({ text, name }: { text: string; name: string }) {
  const t = useT();
  const { rows, more } = useMemo(() => parseDelimited(text, delimiterOf(name, text), MAX_TABLE_ROWS + 1), [text, name]);
  const [head = [], ...body] = rows;
  const columns = Math.max(0, ...rows.map((row) => row.length));
  const cells = Array.from({ length: Math.min(columns, MAX_TABLE_COLUMNS) }, (_, i) => i);
  // A column of numbers is lined up at its end, its heading too.
  const numeric = cells.map((c) => NUMBER.test(body.find((row) => row[c])?.[c]?.trim() ?? ""));
  return (
    <>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a box that scrolls can be reached with the keyboard */}
      <section {...stylex.props(styles.tableBox)} tabIndex={0} aria-label={name}>
        <table {...stylex.props(styles.table)}>
          <thead>
            <tr>
              {cells.map((c) => (
                <th key={c} scope="col" {...stylex.props(styles.cell, styles.head, numeric[c] && styles.number)}>
                  {head[c]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.map((row, r) => (
              <tr key={r}>
                {cells.map((c) => (
                  <td key={c} {...stylex.props(styles.cell, r === body.length - 1 && styles.lastRow, numeric[c] && styles.number)}>
                    {row[c]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      {more && <p {...stylex.props(styles.note)}>{t("media.tableCut", { count: MAX_TABLE_ROWS })}</p>}
      {columns > MAX_TABLE_COLUMNS && <p {...stylex.props(styles.note)}>{t("media.tableColumnsCut", { count: MAX_TABLE_COLUMNS, total: columns })}</p>}
    </>
  );
}

const styles = stylex.create({
  body: {
    display: "flex",
    flexDirection: "column",
    alignItems: "stretch",
    gap: 12,
    minWidth: 0,
  },
  views: {
    alignSelf: "flex-start",
  },
  note: {
    margin: 0,
    fontSize: 12,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  card: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
    minHeight: 200,
    borderRadius: radii.md,
    backgroundColor: colors.tray,
  },
  cardText: {
    fontSize: 13,
    color: colors.muted,
  },
  audio: {
    width: "min(420px, calc(100% - 48px))",
  },
  picture: {
    display: "grid",
    placeItems: "center",
    minHeight: 200,
    padding: 24,
    borderRadius: radii.md,
    backgroundColor: colors.tray,
  },
  svg: {
    display: "block",
    maxWidth: "100%",
    minWidth: "min(160px, 100%)",
    maxHeight: "min(60vh, 360px)",
    objectFit: "contain",
  },
  tableBox: {
    maxHeight: "60vh",
    overflow: "auto",
    // A border, not an inset shadow: the heading row has its own background and would cover a shadow.
    borderWidth: "0.5px",
    borderStyle: "solid",
    borderColor: colors.lineStrong,
    borderRadius: radii.sm,
  },
  table: {
    minWidth: "100%",
    borderCollapse: "separate",
    borderSpacing: 0,
    fontSize: 12,
    lineHeight: "18px",
  },
  cell: {
    maxWidth: 320,
    paddingBlock: 6,
    paddingInline: 10,
    borderBottomWidth: "0.5px",
    borderBottomStyle: "solid",
    borderBottomColor: colors.line,
    overflow: "hidden",
    textAlign: "start",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: colors.text,
  },
  head: {
    position: "sticky",
    top: 0,
    fontWeight: 500,
    color: colors.strong,
    backgroundColor: colors.tray,
  },
  /** The box's own border closes the table. */
  lastRow: {
    borderBottomWidth: 0,
  },
  number: {
    textAlign: "end",
    fontVariantNumeric: "tabular-nums",
  },
  foot: {
    display: "flex",
    alignItems: "center",
    gap: 4,
    width: "100%",
  },
  actions: {
    display: "flex",
    flexShrink: 0,
    marginInlineStart: "auto",
    alignItems: "center",
    gap: 8,
  },
  path: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: 11,
    color: colors.muted,
  },
});
