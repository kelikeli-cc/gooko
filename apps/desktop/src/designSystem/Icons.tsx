import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Switch } from "@/components/ui/Switch";
import * as CentralIcons from "@/icons/central";
import { colors, fontSize, lineHeight, radii, typography } from "@/theme/tokens.stylex";
import { Icon, type IconComponent, type IconSize } from "../icon.tsx";
import type { Section } from "./Foundations.tsx";

const SIZES: readonly IconSize[] = [12, 14, 16, 18, 20];

const TUNED = new Set([
  "IconBan",
  "IconCommits",
  "IconGlobe2",
  "IconImages",
  "IconInbox",
  "IconKey1",
  "IconMacbook",
  "IconPhone",
  "IconProcessor",
  "IconSparkles",
  "IconSquareBehindSquare1",
  "IconTextQuote",
]);

const PAIRS: readonly {
  readonly label: string;
  readonly size: IconSize;
  readonly icons: readonly { readonly name: string; readonly icon: IconComponent }[];
}[] = [
  {
    label: "Message actions (16 px)",
    size: 16,
    icons: [
      { name: "Copy", icon: CentralIcons.IconSquareBehindSquare1 },
      { name: "Quote", icon: CentralIcons.IconTextQuote },
      { name: "Copied", icon: CentralIcons.IconCheckmark2 },
    ],
  },
  {
    label: "Devices (16 px)",
    size: 16,
    icons: [
      { name: "MacBook", icon: CentralIcons.IconMacbook },
      { name: "Phone", icon: CentralIcons.IconPhone },
      { name: "iMac", icon: CentralIcons.IconImac },
    ],
  },
  {
    label: "Settings sidebar (16 px)",
    size: 16,
    icons: [
      { name: "General", icon: CentralIcons.IconSettingsGear2 },
      { name: "Assistants", icon: CentralIcons.IconSparkles },
      { name: "Notify", icon: CentralIcons.IconBell },
      { name: "Secrets", icon: CentralIcons.IconKey1 },
      { name: "Browser", icon: CentralIcons.IconGlobe2 },
      { name: "Models", icon: CentralIcons.IconProcessor },
      { name: "Disable", icon: CentralIcons.IconBan },
    ],
  },
  {
    label: "Main sidebar & Git (16 px)",
    size: 16,
    icons: [
      { name: "For you", icon: CentralIcons.IconInbox },
      { name: "Project", icon: CentralIcons.IconFolder1 },
      { name: "Schedules", icon: CentralIcons.IconClock },
      { name: "Commits", icon: CentralIcons.IconCommits },
      { name: "Branch", icon: CentralIcons.IconBranch },
      { name: "Media", icon: CentralIcons.IconImages },
    ],
  },
];

const ALL_ICONS: readonly (readonly [string, IconComponent])[] = Object.entries(CentralIcons)
  .filter((entry): entry is [string, IconComponent] => entry[0].startsWith("Icon") && typeof entry[1] === "function")
  .sort(([a], [b]) => a.localeCompare(b));

function KeylineOverlay({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" {...stylex.props(styles.keyline)}>
      <line x1="12" y1="0" x2="12" y2="24" stroke="currentColor" strokeWidth="0.5" strokeDasharray="1 1.5" />
      <line x1="0" y1="12" x2="24" y2="12" stroke="currentColor" strokeWidth="0.5" strokeDasharray="1 1.5" />
      <circle cx="12" cy="12" r="9.25" stroke="currentColor" strokeWidth="0.6" />
      <rect x="3.75" y="3.75" width="16.5" height="16.5" rx="1.5" stroke="currentColor" strokeWidth="0.6" />
    </svg>
  );
}

function IconsAudit() {
  const [size, setSize] = useState<IconSize>(16);
  const [blur, setBlur] = useState(false);
  const [keylines, setKeylines] = useState(false);

  return (
    <div {...stylex.props(styles.stack)}>
      <div {...stylex.props(styles.controls)}>
        <SegmentedControl
          size="sm"
          aria-label="Icon size"
          value={String(size)}
          onChange={(v) => setSize(Number(v) as IconSize)}
          options={SIZES.map((s) => ({ value: String(s), label: `${s} px` }))}
        />
        <div {...stylex.props(styles.toggle)}>
          <Switch checked={blur} onCheckedChange={setBlur} aria-label="Blur test" />
          <span>Blur test (2 px)</span>
        </div>
        <div {...stylex.props(styles.toggle)}>
          <Switch checked={keylines} onCheckedChange={setKeylines} aria-label="Keylines" />
          <span>Keylines</span>
        </div>
      </div>

      <div>
        <h3 {...stylex.props(styles.group)}>Naked icon rows</h3>
        <p {...stylex.props(styles.says)}>Real side-by-side pairs without labels. Toggle Blur test to compare ink blob size and center of mass.</p>
        <div {...stylex.props(styles.pairsGrid)}>
          {PAIRS.map((row) => (
            <div key={row.label} {...stylex.props(styles.pairCard)}>
              <span {...stylex.props(styles.pairLabel)}>{row.label}</span>
              <div {...stylex.props(styles.pairIcons)}>
                {row.icons.map(({ name, icon }) => (
                  <span key={name} title={name} {...stylex.props(styles.glyphBox)}>
                    {keylines && <KeylineOverlay size={row.size} />}
                    <span {...stylex.props(styles.glyphWrap, blur && styles.blurred)}>
                      <Icon icon={icon} size={row.size} />
                    </span>
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div>
        <h3 {...stylex.props(styles.group)}>All {ALL_ICONS.length} icons</h3>
        <p {...stylex.props(styles.says)}>Hand-tuned optical paths ({TUNED.size}) carry a subtle corner dot; every straight edge sits on the .25 / .75 grid.</p>
        <ul {...stylex.props(styles.catalog)}>
          {ALL_ICONS.map(([name, Glyph]) => (
            <li key={name} title={name} {...stylex.props(styles.tile)}>
              {TUNED.has(name) && <span {...stylex.props(styles.tunedDot)} aria-hidden="true" />}
              <span {...stylex.props(styles.glyphBox)}>
                {keylines && <KeylineOverlay size={size} />}
                <span {...stylex.props(styles.glyphWrap, blur && styles.blurred)}>
                  <Icon icon={Glyph} size={size} />
                </span>
              </span>
              <span {...stylex.props(styles.tileName)}>{name.replace(/^Icon/, "")}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export const ICON_SECTIONS: readonly Section[] = [
  {
    title: "Icons",
    note: "Central Icons on a 24-unit .25 / .75 pixel grid with unified stroke weight. Inspect optical weight with Blur test and Keylines before adding or tuning a glyph.",
    Body: IconsAudit,
  },
];

const styles = stylex.create({
  stack: { display: "grid", gap: 20 },
  controls: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 16 },
  toggle: {
    display: "inline-flex",
    alignItems: "center",
    gap: 8,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.text,
  },
  group: { margin: 0, fontSize: fontSize.body, lineHeight: lineHeight.body, fontWeight: 500, color: colors.strong },
  says: { marginTop: 2, marginBottom: 10, fontSize: fontSize.small, lineHeight: lineHeight.small, color: colors.muted },
  pairsGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 10 },
  pairCard: {
    display: "grid",
    gap: 8,
    paddingBlock: 10,
    paddingInline: 12,
    borderRadius: radii.md,
    borderWidth: 0.5,
    borderStyle: "solid",
    borderColor: colors.line,
    backgroundColor: colors.card,
  },
  pairLabel: { fontSize: fontSize.caption, lineHeight: lineHeight.caption, color: colors.muted },
  pairIcons: { display: "flex", alignItems: "center", gap: 8, color: colors.ink },
  glyphBox: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: 28,
    height: 28,
    borderRadius: radii.sm,
    backgroundColor: colors.tray,
  },
  glyphWrap: { display: "inline-flex", alignItems: "center", justifyContent: "center" },
  blurred: { filter: "blur(1.8px)" },
  keyline: { position: "absolute", pointerEvents: "none", color: colors.accent, opacity: 0.35 },
  catalog: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(92px, 1fr))",
    gap: 6,
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  tile: {
    position: "relative",
    display: "grid",
    justifyItems: "center",
    gap: 6,
    paddingBlock: 10,
    paddingInline: 6,
    borderRadius: radii.md,
    borderWidth: 0.5,
    borderStyle: "solid",
    borderColor: colors.line,
    backgroundColor: colors.card,
    color: colors.ink,
  },
  tunedDot: {
    position: "absolute",
    top: 6,
    right: 6,
    width: 5,
    height: 5,
    borderRadius: radii.pill,
    backgroundColor: colors.link,
  },
  tileName: {
    maxWidth: "100%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontFamily: typography.mono,
    fontSize: fontSize.caption,
    lineHeight: lineHeight.caption,
    color: colors.muted,
  },
});
