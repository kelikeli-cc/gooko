// The design system on one page: every token and every shared control, in light and in dark. Only in
// development: `pnpm desktop:dev`, then http://localhost:5199/design-system.html. What belongs where, and why:
// docs/design-system.md.
import * as stylex from "@stylexjs/stylex";
import { createRoot } from "react-dom/client";
import "../index.css";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Toaster } from "@/components/ui/Toaster";
import { TooltipProvider } from "@/components/ui/Tooltip";
import { colors, focusRing, fontSize, lineHeight, radii, shadows } from "@/theme/tokens.stylex";
import { setThemeMode, type ThemeMode, useThemeMode } from "../theme.ts";
import { CONTROL_SECTIONS } from "./Controls.tsx";
import { CONVERSATION_SECTIONS } from "./Conversation.tsx";
import { FOUNDATION_SECTIONS } from "./Foundations.tsx";
import { ICON_SECTIONS } from "./Icons.tsx";

const SECTIONS = [...FOUNDATION_SECTIONS, ...ICON_SECTIONS, ...CONVERSATION_SECTIONS, ...CONTROL_SECTIONS];
const MODES: readonly ThemeMode[] = ["light", "dark", "system"];

function DesignSystem() {
  const mode = useThemeMode();
  return (
    <div {...stylex.props(styles.page)}>
      <nav aria-label="Sections" {...stylex.props(styles.nav)}>
        <h1 {...stylex.props(styles.name)}>Design system</h1>
        {SECTIONS.map(({ title }) => (
          <a key={title} href={`#${title}`} {...stylex.props(styles.link)}>
            {title}
          </a>
        ))}
      </nav>
      <main {...stylex.props(styles.main)}>
        <header {...stylex.props(styles.bar)}>
          <SegmentedControl
            size="sm"
            aria-label="Light or dark"
            value={mode}
            onChange={setThemeMode}
            options={MODES.map((value) => ({ value, label: value }))}
          />
        </header>
        <div {...stylex.props(styles.sections)}>
          {SECTIONS.map(({ title, note, Body }) => (
            <section key={title} id={title} {...stylex.props(styles.section)}>
              <h2 {...stylex.props(styles.title)}>{title}</h2>
              <p {...stylex.props(styles.note)}>{note}</p>
              <Body />
            </section>
          ))}
        </div>
      </main>
    </div>
  );
}

const styles = stylex.create({
  page: { display: "flex", height: "100%" },
  nav: { flexShrink: 0, width: 200, overflowY: "auto", paddingBlock: 24, paddingInline: 12, backgroundColor: colors.page },
  name: { marginBlock: 0, marginInline: 12, paddingBottom: 12, fontSize: fontSize.title, lineHeight: lineHeight.title, fontWeight: 500, color: colors.strong },
  link: {
    display: "block",
    paddingBlock: 4,
    paddingInline: 12,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    color: { default: colors.text, ":hover": colors.ink },
    textDecoration: "none",
    outline: { default: "none", ":focus-visible": focusRing.line },
    outlineOffset: focusRing.inside,
  },
  main: { flex: 1, minWidth: 0, overflowY: "auto", backgroundColor: colors.panel, boxShadow: shadows.hairline },
  bar: {
    position: "sticky",
    top: 0,
    zIndex: 10,
    display: "flex",
    gap: 12,
    paddingBlock: 12,
    paddingInline: 32,
    backgroundColor: colors.panel,
    borderBottomWidth: 0.5,
    borderBottomStyle: "solid",
    borderBottomColor: colors.line,
  },
  sections: { display: "grid", gap: 32, maxWidth: 1040, paddingBlock: 24, paddingInline: 32 },
  section: { minWidth: 0, scrollMarginTop: 64 },
  title: { margin: 0, fontSize: fontSize.heading, lineHeight: lineHeight.heading, fontWeight: 600, color: colors.strong },
  note: { marginTop: 2, marginBottom: 16, maxWidth: 640, fontSize: fontSize.body, lineHeight: lineHeight.body, color: colors.muted },
});

createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <DesignSystem />
    <Toaster />
  </TooltipProvider>,
);
