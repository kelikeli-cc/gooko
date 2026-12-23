// The first-run page, shared by Onboarding, FirstRunSetup, and SetupGate's brief post-pairing handoff. On the left one
// thing to do at a time on the panel color, with where setup is at the top and the language in the window's corner; on the right
// a picture of Gooko's window filling in (WorkspacePreview), which a narrow window leaves out.

import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { StatusText } from "@/components/StatusText";
import { IconChevronLeftMedium } from "@/icons/central";
import { LanguageSelect } from "../../components/LanguageSelect.tsx";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { shellStyles } from "./OnboardingShell.styles.ts";
import { type SetupStage, StepBars } from "./StepBars.tsx";
import { WelcomeScenes } from "./WelcomeScenes.tsx";
import { type SetupProgress, WorkspacePreview } from "./WorkspacePreview.tsx";

export interface OnboardingShellProps {
  children?: ReactNode;
  /** How far setup is, for the picture; without it the picture is what Gooko does. */
  preview?: SetupProgress;
  /** Which step this is; the welcome screen has none. */
  stage?: SetupStage;
  /** Preserves `data-shot="ob-card"` on the column for `scripts/ui-shots.sh`. */
  shotId?: string;
  /** Gooko's face over the title, on the first and last screens. */
  mark?: ReactNode;
  /** Shows Back over the title. */
  onBack?: () => void;
  backDisabled?: boolean;
  /** Takes the place of its own skeleton, so it doesn't come in once more. */
  still?: boolean;
  /** The connection is down and coming back; what the page says stays as it was. */
  offline?: boolean;
}

export function OnboardingShell({ children, preview, stage, shotId, mark, onBack, backDisabled, still = false, offline = false }: OnboardingShellProps) {
  const t = useT();
  return (
    <div {...stylex.props(shellStyles.root)}>
      <div {...stylex.props(shellStyles.main)}>
        <div data-drag-region="" {...stylex.props(shellStyles.topBar)}>
          <div {...stylex.props(shellStyles.measure, shellStyles.toEnd)}>{stage && <StepBars stage={stage} />}</div>
        </div>
        <div {...stylex.props(shellStyles.scroll)}>
          {children !== undefined && (
            <div data-shot={shotId} {...stylex.props(shellStyles.column, still && shellStyles.still)}>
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
          {offline && (
            <span role="status" {...stylex.props(shellStyles.offline)}>
              <StatusText tone="warn">{t("status.offline")}</StatusText>
            </span>
          )}
        </div>
      </div>
      <div {...stylex.props(shellStyles.aside)}>{preview ? <WorkspacePreview state={preview} /> : <WelcomeScenes />}</div>
    </div>
  );
}

/**
 * The top of every first-run screen: the title, and at most two short sentences on why it is there. The welcome screen has
 * a tagline instead, as large as the title: the two read as one.
 */
export function OnboardingHead({ title, tagline, subtitle }: { title: ReactNode; tagline?: ReactNode; subtitle?: ReactNode }) {
  return (
    <div {...stylex.props(shellStyles.head)}>
      <h1 {...stylex.props(shellStyles.title)}>{title}</h1>
      {tagline && <p {...stylex.props(shellStyles.title, shellStyles.tagline)}>{tagline}</p>}
      {subtitle && <p {...stylex.props(shellStyles.subtitle)}>{subtitle}</p>}
    </div>
  );
}
