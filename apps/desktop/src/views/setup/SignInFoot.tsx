// The line under the accounts: the other ways in on the left, the way out on the right.

import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { Spinner } from "@/components/ui/Spinner";
import { IconChevronRightMedium } from "@/icons/central";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { styles as onboarding } from "../Onboarding.styles.ts";
import { shellStyles } from "../onboarding/OnboardingShell.styles.ts";
import { signInStyles as styles } from "./SignInChoices.styles.ts";

export function SignInFoot({
  open = false,
  onToggle,
  onLater,
  leaving = false,
  children,
}: {
  open?: boolean;
  /** Without it the other ways are not known yet. */
  onToggle?: () => void;
  onLater: () => void;
  leaving?: boolean;
  /** The other ways. */
  children?: ReactNode;
}) {
  const t = useT();
  return (
    <>
      <div {...stylex.props(styles.foot)}>
        <button
          type="button"
          disabled={!onToggle}
          aria-expanded={open}
          aria-controls="setup-more-sign-ins"
          {...stylex.props(onboarding.devFoldToggle, styles.toggle)}
          onClick={onToggle}
        >
          {t("setup.signInMore")}
          <Icon icon={IconChevronRightMedium} size={12} className={stylex.props(onboarding.devFoldChevron, open && onboarding.devFoldChevronOpen).className} />
        </button>
        <button type="button" disabled={leaving} {...stylex.props(onboarding.devFoldToggle, styles.toggle)} onClick={onLater}>
          {leaving && <Spinner size={12} />}
          {t("setup.later")}
        </button>
      </div>
      <div {...stylex.props(shellStyles.hang)}>
        <div
          id="setup-more-sign-ins"
          inert={!open}
          // In a short window the opened rows would be out of sight.
          onTransitionEnd={(event) => {
            if (open && event.target === event.currentTarget) event.currentTarget.scrollIntoView({ block: "nearest" });
          }}
          {...stylex.props(onboarding.fold, styles.fold, open && onboarding.foldOpen)}
        >
          <div {...stylex.props(styles.more)}>{children}</div>
        </div>
      </div>
    </>
  );
}
