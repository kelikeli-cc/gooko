// Quiet 3-stage monochrome flow bar (Settings → General → Memory): mirrors the exact order of the three switches
// below it (Remember → Recall → Tidy nightly), lighting up each dot as its switch is toggled.

import * as stylex from "@stylexjs/stylex";
import { Fragment } from "react";
import { sx } from "@/components/ui/sx";
import { IconChevronRightMedium } from "@/icons/central";
import { colors, layout, motion, radii } from "@/theme/tokens.stylex";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import type { MemorySwitchKey } from "./settingsRules.ts";

export interface MemoryFlowStripProps {
  readonly states: Readonly<Partial<Record<MemorySwitchKey, boolean>>>;
}

export function MemoryFlowStrip({ states }: MemoryFlowStripProps) {
  const t = useT();
  // Matches MEMORY_SWITCH_KEYS order directly below so toggling switch N lights up dot N.
  const allSteps: readonly { readonly key: MemorySwitchKey; readonly label: string }[] = [
    { key: "memoryCapture", label: t("settings.memoryStepCapture") },
    { key: "memoryRecall", label: t("settings.memoryStepRecall") },
    { key: "memoryDream", label: t("settings.memoryStepTidy") },
  ];
  const steps = allSteps.filter((step) => states[step.key] !== undefined);

  if (steps.length < 2) return null;

  return (
    <div aria-hidden="true" {...stylex.props(styles.strip)}>
      {steps.map((step, i) => {
        const on = Boolean(states[step.key]);
        return (
          <Fragment key={step.key}>
            {i > 0 && <Icon icon={IconChevronRightMedium} size={12} className={sx(styles.arrow)} />}
            <span {...stylex.props(styles.node, on ? styles.nodeOn : styles.nodeOff)}>
              <span {...stylex.props(styles.dot, on ? styles.dotOn : styles.dotOff)} />
              <span>{step.label}</span>
            </span>
          </Fragment>
        );
      })}
    </div>
  );
}

const styles = stylex.create({
  strip: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
    paddingBlock: 10,
    paddingInline: 16,
    backgroundColor: colors.tray,
    borderTopLeftRadius: radii.md,
    borderTopRightRadius: radii.md,
    boxShadow: `inset 0 -0.5px 0 ${colors.line}`,
  },
  node: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    fontSize: 12,
    lineHeight: "16px",
    fontWeight: 500,
    transitionProperty: "color",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  nodeOn: {
    color: colors.strong,
  },
  nodeOff: {
    color: colors.muted,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: "50%",
    flexShrink: 0,
    transitionProperty: "background-color",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  dotOn: {
    backgroundColor: colors.ink,
  },
  dotOff: {
    backgroundColor: colors.faint,
  },
  arrow: {
    color: colors.faint,
    flexShrink: 0,
  },
});
