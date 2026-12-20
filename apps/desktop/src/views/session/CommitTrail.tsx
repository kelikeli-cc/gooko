// The branch's commits (session details → Branch): one line each with a mark on a thin rail and how long ago; a
// click opens who and when, the hash to copy, the size of the change and the message body.

import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import { IconCheckmark2 } from "@/icons/central";
import { colors, radii, typography } from "@/theme/tokens.stylex";
import type { SessionCommitInfo } from "../../clientTypes.ts";
import { systemClock } from "../../clock.ts";
import { CopyButton } from "../../components/CopyButton.tsx";
import { regionLocale, useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { clockOptions } from "../../systemClock.ts";
import { shortDate } from "../../time.ts";

export function CommitTrail({ commits }: { commits: readonly SessionCommitInfo[] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <ul {...stylex.props(styles.list)}>
      {commits.map((c, i) => (
        <CommitRow
          key={c.hash || c.shortHash}
          commit={c}
          last={i === commits.length - 1}
          open={open === (c.hash || c.shortHash)}
          onToggle={() => setOpen((cur) => (cur === (c.hash || c.shortHash) ? null : c.hash || c.shortHash))}
        />
      ))}
    </ul>
  );
}

function CommitRow({ commit: c, last, open, onToggle }: { commit: SessionCommitInfo; last: boolean; open: boolean; onToggle: () => void }) {
  const t = useT();
  const panel = useId();
  const subject = c.subject || t("session.commitUntitled");
  return (
    <li {...stylex.props(styles.item)}>
      {!last && <span aria-hidden="true" {...stylex.props(styles.rail)} />}
      <button type="button" aria-expanded={open} aria-controls={panel} {...stylex.props(styles.row, open && styles.rowOpen)} onClick={onToggle}>
        <span aria-hidden="true" {...stylex.props(styles.mark)}>
          <Icon icon={IconCheckmark2} size={11} />
        </span>
        <span {...stylex.props(styles.subject)}>{subject}</span>
        <time dateTime={new Date(c.timestamp).toISOString()} {...stylex.props(styles.ago)}>
          {sinceShort(c.timestamp, t("session.commitNow"))}
        </time>
      </button>
      {open && (
        <div id={panel} {...stylex.props(styles.detail)}>
          <div {...stylex.props(styles.meta)}>
            <span>{c.author}</span>
            <span aria-hidden="true">·</span>
            <span>{fullDate(c.timestamp)}</span>
          </div>
          <div {...stylex.props(styles.meta)}>
            <span {...stylex.props(styles.hash)}>{c.shortHash}</span>
            <CopyButton value={c.hash || c.shortHash} label={t("composer.copy")} />
            {c.files != null && (
              <>
                <span aria-hidden="true">·</span>
                <span>{t("session.commitFiles", { count: c.files })}</span>
                <span {...stylex.props(styles.added)}>+{c.added ?? 0}</span>
                <span {...stylex.props(styles.removed)}>−{c.removed ?? 0}</span>
              </>
            )}
          </div>
          {c.body && <p {...stylex.props(styles.body)}>{unwrap(c.body)}</p>}
        </div>
      )}
    </li>
  );
}

/** "now", "12m", "8h", "3d", then the date. */
function sinceShort(at: number, now: string): string {
  const s = Math.max(0, (Date.now() - at) / 1000);
  if (s < 60) return now;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86_400) return `${Math.floor(s / 86_400)}d`;
  return shortDate(at);
}

const fullDateFormats = new Map<string, Intl.DateTimeFormat>();
const fullDate = (at: number) => {
  const locale = regionLocale();
  const { hourCycle } = systemClock();
  const key = `${locale}|${hourCycle}`;
  let fmt = fullDateFormats.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", day: "numeric", ...clockOptions(hourCycle) });
    fullDateFormats.set(key, fmt);
  }
  return fmt.format(at);
};

/** Git bodies are wrapped by hand; join the wrapped lines, keep blank lines and list items. */
const unwrap = (body: string) => body.replace(/([^\n])\n(?![\n\s]*(?:[-*•]|\d+\.)\s)(?=[^\n])/g, "$1 ");

const MARK = 18;

const styles = stylex.create({
  list: { display: "grid", gridTemplateColumns: "minmax(0, 1fr)", margin: 0, padding: 0, listStyle: "none" },
  item: { position: "relative", minWidth: 0 },
  // The rail from this commit's mark down to the next one.
  rail: { position: "absolute", top: 8 + MARK, bottom: -8, left: 8 + MARK / 2 - 0.5, width: 1, backgroundColor: colors.line },
  row: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: 10,
    width: "100%",
    minHeight: 34,
    paddingBlock: 6,
    paddingInline: 8,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.wash },
    color: colors.ink,
    font: "inherit",
    textAlign: "start",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    outlineOffset: -2,
    transitionProperty: "background-color",
    transitionDuration: "120ms",
  },
  rowOpen: { backgroundColor: { default: colors.wash, ":hover": colors.wash } },
  mark: {
    display: "grid",
    flex: "none",
    placeItems: "center",
    width: MARK,
    height: MARK,
    borderRadius: "50%",
    backgroundColor: colors.chip,
    color: colors.strong,
  },
  subject: { flex: 1, minWidth: 0, overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis", fontSize: 13 },
  ago: { flex: "none", fontSize: 12, color: colors.muted, fontVariantNumeric: "tabular-nums" },
  detail: { display: "grid", gap: 4, paddingTop: 6, paddingBottom: 10, paddingInlineStart: 8 + MARK + 10, paddingInlineEnd: 8 },
  meta: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, fontSize: 12.5, lineHeight: "22px", color: colors.muted },
  hash: { fontFamily: typography.mono, fontSize: 12 },
  added: { color: colors.ok, fontVariantNumeric: "tabular-nums" },
  removed: { color: colors.danger, fontVariantNumeric: "tabular-nums" },
  body: { margin: 0, marginTop: 2, fontSize: 12.5, lineHeight: "19px", color: colors.text, whiteSpace: "pre-line", overflowWrap: "anywhere" },
});
