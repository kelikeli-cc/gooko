// Centered single-column shell shared by Onboarding, FirstRunSetup, and SetupGate's brief post-pairing handoff.
// No card: a narrow column straight on the page, the language at the top right, a quiet way back under the column's
// own content (where the eye already is, not up by the traffic lights), and an optional footer (setup's steps).

import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { IconChevronLeftMedium } from "@/icons/central";
import { LanguageSelect } from "../../components/LanguageSelect.tsx";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { shellStyles } from "./OnboardingShell.styles.ts";

export interface OnboardingShellProps {
  children?: ReactNode;
  /** A wider column (400px) for provider lists and model verification. */
  wide?: boolean;
  /** Preserves `data-shot="ob-card"` on the column for `scripts/ui-shots.sh`. */
  shotId?: string;
  /** Shows Back at the top left. */
  onBack?: () => void;
  backDisabled?: boolean;
  /** Pinned to the bottom of the page, under the column. */
  footer?: ReactNode;
}

export function OnboardingShell({ children, wide = false, shotId, onBack, backDisabled, footer }: OnboardingShellProps) {
  const t = useT();
  return (
    <div {...stylex.props(shellStyles.root)}>
      <div data-drag-region="" {...stylex.props(shellStyles.topBar)}>
        <span />
        <div {...stylex.props(shellStyles.noDrag)}>
          <LanguageSelect size="sm" xstyle={shellStyles.langSelect} />
        </div>
      </div>
      <div {...stylex.props(shellStyles.scroll)}>
        {children !== undefined && (
          <div data-shot={shotId} {...stylex.props(shellStyles.column, wide && shellStyles.columnWide)}>
            {children}
            {onBack && (
              <button type="button" {...stylex.props(shellStyles.back)} disabled={backDisabled} onClick={onBack}>
                <Icon icon={IconChevronLeftMedium} size={12} />
                {t("settings.back")}
              </button>
            )}
          </div>
        )}
        {footer && <div {...stylex.props(shellStyles.footer)}>{footer}</div>}
      </div>
    </div>
  );
}

/** The top of every first-run screen: a mark, the title, and at most one line under it. */
export function OnboardingHead({ icon, title, subtitle, hero = false }: { icon: ReactNode; title: ReactNode; subtitle?: ReactNode; hero?: boolean }) {
  return (
    <div {...stylex.props(shellStyles.head, hero && shellStyles.headHero)}>
      {icon}
      <div {...stylex.props(shellStyles.headText)}>
        <h1 {...stylex.props(shellStyles.title, hero && shellStyles.titleHero)}>{title}</h1>
        {subtitle && <p {...stylex.props(shellStyles.subtitle)}>{subtitle}</p>}
      </div>
    </div>
  );
}

/** A step's own mark: its icon in a small rounded tile. */
export function OnboardingMark({ icon }: { icon: Parameters<typeof Icon>[0]["icon"] }) {
  return (
    <span {...stylex.props(shellStyles.mark)} aria-hidden="true">
      <Icon icon={icon} size={18} />
    </span>
  );
}
