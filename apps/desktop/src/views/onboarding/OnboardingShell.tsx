// The first-run page, shared by Onboarding, FirstRunSetup, and SetupGate's brief post-pairing handoff. On the left one
// thing to do at a time on the panel color, with where setup is at the top and the language in the window's corner; on the right
// a picture of Gooko's window filling in (WorkspacePreview), which a narrow window leaves out.

import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { IconChevronLeftMedium } from "@/icons/central";
import { LanguageSelect } from "../../components/LanguageSelect.tsx";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { shellStyles } from "./OnboardingShell.styles.ts";
import { type SetupStage, StepBars } from "./StepBars.tsx";
import { type PreviewState, WorkspacePreview } from "./WorkspacePreview.tsx";

export interface OnboardingShellProps {
  children?: ReactNode;
  preview: PreviewState;
  /** Which of the three steps this is; the welcome screen has none. */
  stage?: SetupStage;
  /** Preserves `data-shot="ob-card"` on the column for `scripts/ui-shots.sh`. */
  shotId?: string;
  /** Gooko's face over the title, on the first and last screens. */
  mark?: ReactNode;
  /** Shows Back over the title. */
  onBack?: () => void;
  backDisabled?: boolean;
}

export function OnboardingShell({ children, preview, stage, shotId, mark, onBack, backDisabled }: OnboardingShellProps) {
  const t = useT();
  return (
    <div {...stylex.props(shellStyles.root)}>
      <div {...stylex.props(shellStyles.main)}>
        <div data-drag-region="" {...stylex.props(shellStyles.topBar)}>
          <div {...stylex.props(shellStyles.measure, shellStyles.toEnd)}>{stage && <StepBars current={stage} />}</div>
        </div>
        <div {...stylex.props(shellStyles.scroll)}>
          {children !== undefined && (
            <div data-shot={shotId} {...stylex.props(shellStyles.column)}>
              {(onBack || mark) && (
                <div {...stylex.props(shellStyles.over)}>
                  {onBack ? (
                    <button type="button" {...stylex.props(shellStyles.back)} disabled={backDisabled} onClick={onBack}>
                      <Icon icon={IconChevronLeftMedium} size={14} />
                      {t("settings.back")}
                    </button>
                  ) : (
                    mark
                  )}
                </div>
              )}
              {children}
            </div>
          )}
        </div>
        <div {...stylex.props(shellStyles.foot)}>
          <LanguageSelect size="sm" xstyle={shellStyles.langSelect} />
        </div>
      </div>
      <div {...stylex.props(shellStyles.aside)}>
        <WorkspacePreview state={preview} />
      </div>
    </div>
  );
}

/** The top of every first-run screen: the title, and at most two short sentences on why it is there. */
export function OnboardingHead({ title, subtitle, more }: { title: ReactNode; subtitle?: ReactNode; more?: ReactNode }) {
  return (
    <div {...stylex.props(shellStyles.head)}>
      <h1 {...stylex.props(shellStyles.title)}>{title}</h1>
      {subtitle && <p {...stylex.props(shellStyles.subtitle, more !== undefined && shellStyles.lead)}>{subtitle}</p>}
      {more && <p {...stylex.props(shellStyles.subtitle, shellStyles.quiet)}>{more}</p>}
    </div>
  );
}
