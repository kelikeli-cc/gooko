// Skills as a grid of cards (settings → Skills): a glyph for the scope, the name, two lines of description, tags for
// what is special about it, and an on/off switch in the corner. Also the drop zone that fills the new-skill form from a SKILL.md.

import * as stylex from "@stylexjs/stylex";
import { type DragEvent, type ReactNode, useRef, useState } from "react";
import { Skeleton } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconFileText } from "@/icons/central";
import { colors, radii, shadows, typography } from "@/theme/tokens.stylex";
import type { SkillInfo } from "../../client.ts";
import type { PlainMessageKey } from "../../i18n.ts";
import { Icon, type IconComponent } from "../../icon.tsx";

export type SkillTag = { label: string; tone?: "warning"; title?: string };

/** Why a skill cannot be used, on its card and in its form. */
export const SKILL_PROBLEM = {
  "no-description": "skills.problemNoDescription",
  unreadable: "skills.problemUnreadable",
} as const satisfies Record<NonNullable<SkillInfo["problem"]>, PlainMessageKey>;

export function SkillGrid({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} {...stylex.props(styles.grid)}>
      {children}
    </ul>
  );
}

export function SkillTile({
  name,
  description,
  icon,
  tags,
  enabled,
  fresh,
  onOpen,
  onToggle,
}: {
  name: string;
  description: string;
  icon: IconComponent;
  tags: readonly SkillTag[];
  /** Missing for one that cannot be used: no switch, and its tag says why. */
  enabled?: boolean;
  /** Just added: the card lights up for a moment. */
  fresh?: boolean;
  onOpen: () => void;
  onToggle: (on: boolean) => void;
}) {
  return (
    <li {...stylex.props(styles.card, fresh && styles.fresh)}>
      <button type="button" {...stylex.props(stylex.defaultMarker(), styles.open, enabled === false && styles.off)} onClick={onOpen}>
        <span {...stylex.props(styles.head)}>
          <span aria-hidden="true" {...stylex.props(styles.glyph)}>
            <Icon icon={icon} size={14} />
          </span>
          <span {...stylex.props(styles.name)}>{name}</span>
        </span>
        <span {...stylex.props(styles.desc)}>{description}</span>
      </button>
      {tags.length > 0 && (
        <span {...stylex.props(styles.tags, enabled === false && styles.off)}>
          {tags.map((tag) => {
            const chip = (
              <span key={tag.label} {...stylex.props(styles.tag, tag.tone === "warning" && styles.tagWarning, tag.title != null && styles.tagHover)}>
                {tag.label}
              </span>
            );
            return tag.title ? (
              <Tooltip key={tag.label} content={tag.title}>
                {chip}
              </Tooltip>
            ) : (
              chip
            );
          })}
        </span>
      )}
      {enabled !== undefined && <Switch size="sm" checked={enabled} onCheckedChange={onToggle} aria-label={name} xstyle={styles.corner} />}
    </li>
  );
}

/** A card's shape while the list loads. */
export function SkillTileSkeleton({ width }: { width: number }) {
  return (
    <li aria-hidden="true" {...stylex.props(styles.card, styles.skeleton)}>
      <span {...stylex.props(styles.head)}>
        <Skeleton width={22} height={22} radius={6} />
        <Skeleton width={width} height={12} radius={4} />
      </span>
      <span {...stylex.props(styles.skeletonDesc)}>
        <Skeleton width="94%" height={10} radius={4} />
        <Skeleton width="72%" height={10} radius={4} />
      </span>
      <span {...stylex.props(styles.corner)}>
        <Skeleton width={26} height={16} radius={9} />
      </span>
    </li>
  );
}

export type SkillFile = { name: string; description: string; body: string; disableModelInvocation: boolean };

/** Drop a SKILL.md here, or click to pick one: its frontmatter fills the name and description, the rest the body. */
export function SkillFileDrop({ title, subtitle, onFile }: { title: string; subtitle?: string; onFile: (file: SkillFile) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const read = async (file: File | undefined) => {
    if (file) onFile(parseSkillMarkdown(await file.text()));
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void read(e.dataTransfer.files[0]);
  };
  return (
    <button
      type="button"
      {...stylex.props(styles.drop, over && styles.dropOver)}
      onClick={() => input.current?.click()}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
    >
      <Icon icon={IconFileText} size={16} />
      <span {...stylex.props(styles.dropText)}>
        <span {...stylex.props(styles.dropTitle)}>{title}</span>
        {subtitle && <span>{subtitle}</span>}
      </span>
      <input
        ref={input}
        type="file"
        accept=".md,.markdown,text/markdown,text/plain"
        hidden
        onChange={(e) => {
          void read(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
    </button>
  );
}

/** What the form takes from a SKILL.md; plain `key: value`, quoted values and `>` / `|` blocks in the frontmatter. */
function parseSkillMarkdown(raw: string): SkillFile {
  const text = raw.replace(/\r\n/g, "\n");
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/.exec(text);
  if (!match) return { name: "", description: "", body: text.trim(), disableModelInvocation: false };
  const fields: Record<string, string> = {};
  const lines = match[1]!.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const m = /^([A-Za-z_-]+):\s*(.*)$/.exec(lines[i]!);
    if (!m) continue;
    let value = m[2]!.trim();
    if (/^[>|][+-]?$/.test(value)) {
      const block: string[] = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]!) || lines[i + 1] === "")) block.push(lines[++i]!.trim());
      value = value.startsWith(">") ? block.filter(Boolean).join(" ") : block.join("\n").trim();
    } else if (/^(["']).*\1$/.test(value)) {
      value = value.slice(1, -1);
    }
    fields[m[1]!.toLowerCase()] = value;
  }
  return {
    name: fields.name ?? "",
    description: fields.description ?? "",
    body: match[2]!.trim(),
    disableModelInvocation: fields["disable-model-invocation"] === "true",
  };
}

const styles = stylex.create({
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(232px, 1fr))",
    gap: 12,
    marginTop: 12,
    marginBottom: 0,
    marginInline: 0,
    padding: 0,
    listStyle: "none",
  },
  card: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    gap: 8,
    minWidth: 0,
    padding: 14,
    borderRadius: radii.md,
    backgroundColor: { default: colors.card, ":hover": colors.wash },
    boxShadow: shadows.card,
    outline: { default: "none", [stylex.when.descendant(":focus-visible")]: `2px solid ${colors.focus}` },
    outlineOffset: 2,
    transitionProperty: "background-color",
    transitionDuration: "600ms",
  },
  fresh: { backgroundColor: colors.select, transitionDuration: "0s" },
  // The whole card opens the skill, apart from the switch in the corner.
  open: {
    display: "grid",
    gap: 8,
    minWidth: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: "inherit",
    font: "inherit",
    textAlign: "start",
    outline: "none",
    "::after": { content: '""', position: "absolute", inset: 0, borderRadius: radii.md },
  },
  off: { opacity: 0.55 },
  head: { display: "flex", alignItems: "center", gap: 10, minWidth: 0, paddingInlineEnd: 34 },
  glyph: {
    display: "grid",
    flex: "none",
    placeItems: "center",
    width: 22,
    height: 22,
    borderRadius: 6,
    backgroundColor: colors.chip,
    color: colors.text,
  },
  name: {
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    fontFamily: typography.mono,
    fontSize: 13,
    fontWeight: 500,
    color: colors.strong,
  },
  desc: {
    display: "-webkit-box",
    minHeight: 36,
    overflow: "hidden",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    fontSize: 13,
    lineHeight: "18px",
    color: colors.muted,
  },
  // Above the card's click area only where a tag has a tooltip to show.
  tags: { position: "relative", display: "flex", flexWrap: "wrap", gap: 6, minWidth: 0, pointerEvents: "none" },
  tag: {
    display: "inline-flex",
    alignItems: "center",
    height: 20,
    paddingInline: 7,
    borderRadius: radii.xs,
    backgroundColor: colors.tray,
    fontSize: 12,
    color: colors.muted,
    whiteSpace: "nowrap",
  },
  tagHover: { pointerEvents: "auto" },
  tagWarning: { backgroundColor: colors.warnSoft, color: colors.warn },
  corner: { position: "absolute", top: 15, right: 14 },
  skeleton: { pointerEvents: "none", backgroundColor: colors.card },
  skeletonDesc: { display: "flex", flexDirection: "column", justifyContent: "center", gap: 6, minHeight: 36 },
  drop: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    width: "100%",
    paddingBlock: 12,
    paddingInline: 14,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colors.lineStrong,
    borderRadius: radii.md,
    backgroundColor: "transparent",
    color: colors.muted,
    font: "inherit",
    fontSize: 12.5,
    textAlign: "start",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    transitionProperty: "background-color, border-color",
    transitionDuration: "140ms",
    ":hover": { backgroundColor: colors.wash },
  },
  dropOver: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  dropText: { display: "grid", gap: 2 },
  dropTitle: { fontSize: 13, fontWeight: 500, color: colors.ink },
});
