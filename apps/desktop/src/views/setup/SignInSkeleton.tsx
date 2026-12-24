// The card of accounts while the host is asked which there are. Its ground is there from the start and only what is on
// it is held back, so the page around it, which is known, never moves.

import * as stylex from "@stylexjs/stylex";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { useT } from "../../i18n.ts";
import { signInStyles } from "./SignInChoices.styles.ts";

/** Name and what it takes, about as wide as Claude's, ChatGPT's and Gemini's are. */
const ROWS = [
  [44, 96],
  [54, 104],
  [42, 60],
] as const;

export function SignInSkeleton() {
  const t = useT();
  return (
    <div {...stylex.props(signInStyles.list)}>
      <Loading label={t("chat.loading")}>
        {ROWS.map(([name, plan]) => (
          <div key={name} {...stylex.props(signInStyles.row)}>
            <Skeleton width={20} height={20} radius={6} />
            <span {...stylex.props(signInStyles.rowText)}>
              <Skeleton width={name} height={10} line={20} />
              <Skeleton width={plan} height={10} line={20} />
            </span>
            <span {...stylex.props(styles.chevron)} />
          </div>
        ))}
      </Loading>
    </div>
  );
}

const styles = stylex.create({
  // As wide as the list's arrow.
  chevron: { width: 12 },
});
