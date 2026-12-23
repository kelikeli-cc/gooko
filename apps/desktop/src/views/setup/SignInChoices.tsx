// The model step while no one is signed in: the three accounts most people have, each one click from its sign-in, which
// takes this page's place (SignInPane). The rest (the host's own Pi sign-ins, DeepSeek, other providers and API keys) is
// folded under them.

import * as stylex from "@stylexjs/stylex";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useLayoutEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { toast } from "@/components/ui/Toaster";
import { IconChevronRightMedium, IconConsole, IconKey1 } from "@/icons/central";
import { colors, layout, motion, radii } from "@/theme/tokens.stylex";
import type { GookoClient } from "../../client.ts";
import { ProviderMark } from "../../components/ProviderMark.tsx";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { styles as onboarding } from "../Onboarding.styles.ts";
import { shellStyles } from "../onboarding/OnboardingShell.styles.ts";
import { ModelLoginDialog } from "../settings/ModelLoginDialog.tsx";
import { ModelLoginSteps, useLoginAction, useLoginHead } from "../settings/ModelLoginSteps.tsx";
import type { ModelAuthList } from "../settings/modelAuthTypes.ts";
import { errorText, settingsKeys } from "../settings/queries.ts";
import { CardSkeleton } from "../settings/SettingsSkeletons.tsx";
import { useModelLogin } from "../settings/useModelLogin.ts";
import { type FeaturedPlan, type FeaturedSignIn, featuredSignIns } from "./featuredSignIns.ts";

export function SignInChoices({
  client,
  onPick,
  onChanged,
  onLater,
  leaving,
}: {
  client: GookoClient;
  onPick: (picked: PickedSignIn) => void;
  onChanged: () => void;
  onLater: () => void;
  leaving: boolean;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const listQuery = useQuery({
    queryKey: settingsKeys.modelAuth,
    queryFn: () => client.request<ModelAuthList>("model_auth", { action: "list" }),
  });
  const list = listQuery.data;
  /** The dialog with every provider. */
  const [all, setAll] = useState(false);
  const [more, setMore] = useState(false);
  const linkPi = useMutation({
    mutationFn: () => client.request<Partial<ModelAuthList>>("model_auth", { action: "link_pi" }),
    onSuccess: (next) => {
      queryClient.setQueryData<ModelAuthList>(settingsKeys.modelAuth, (prev) => (prev ? { ...prev, ...next } : prev));
      onChanged();
    },
    onError: (reason) => toast.error(errorText(reason)),
  });

  if (!list) {
    if (!listQuery.isError) return <CardSkeleton rows={3} variant="list" label={t("chat.loading")} />;
    return (
      <div {...stylex.props(styles.list, styles.failed)}>
        <span {...stylex.props(styles.text)}>
          <span {...stylex.props(styles.title)}>{t("modelAuth.loadFailed")}</span>
          <span {...stylex.props(styles.desc)}>{errorText(listQuery.error)}</span>
        </span>
        <Button size="sm" variant="secondary" onClick={() => void listQuery.refetch()}>
          {t("settings.retry")}
        </Button>
      </div>
    );
  }

  const deepseek = list.providers.find((p) => p.id === "deepseek" && p.apiKey);
  return (
    <>
      <div {...stylex.props(styles.list, styles.rise)}>
        {featuredSignIns(list.providers).map(({ plan, provider, method }) => (
          <button
            key={plan}
            type="button"
            data-shot="ob-sign-in"
            disabled={linkPi.isPending}
            onClick={() => onPick({ provider, method })}
            {...stylex.props(styles.row, stylex.defaultMarker())}
          >
            <ProviderMark provider={provider.id} size={20} />
            <span {...stylex.props(styles.rowText)}>
              <span {...stylex.props(styles.title)}>{PLAN_NAMES[plan]}</span>
              <span {...stylex.props(styles.desc)}>{t(`setup.signIn.${plan}`)}</span>
            </span>
            <Icon icon={IconChevronRightMedium} size={14} className={stylex.props(styles.chevron).className} />
          </button>
        ))}
      </div>
      <div {...stylex.props(styles.foot)}>
        <button
          type="button"
          aria-expanded={more}
          aria-controls="setup-more-sign-ins"
          {...stylex.props(onboarding.devFoldToggle, styles.toggle)}
          onClick={() => setMore((open) => !open)}
        >
          {t("setup.signInMore")}
          <Icon icon={IconChevronRightMedium} size={13} className={stylex.props(onboarding.devFoldChevron, more && onboarding.devFoldChevronOpen).className} />
        </button>
        <button type="button" disabled={leaving} {...stylex.props(onboarding.devFoldToggle, styles.toggle)} onClick={onLater}>
          {leaving && <Spinner size={12} />}
          {t("setup.later")}
        </button>
      </div>
      <div {...stylex.props(shellStyles.hang)}>
        <div
          id="setup-more-sign-ins"
          inert={!more}
          // In a short window the opened rows would be out of sight.
          onTransitionEnd={(event) => {
            if (more && event.target === event.currentTarget) event.currentTarget.scrollIntoView({ block: "nearest" });
          }}
          {...stylex.props(onboarding.fold, styles.fold, more && onboarding.foldOpen)}
        >
          <div {...stylex.props(styles.more)}>
            {list.piLink.available && !list.piLink.linked && (
              <MoreRow
                mark={<Icon icon={IconConsole} size={15} />}
                title={t("setup.signInPi")}
                busy={linkPi.isPending}
                disabled={linkPi.isPending}
                onClick={() => linkPi.mutate()}
              />
            )}
            {deepseek && (
              <MoreRow
                mark={<ProviderMark provider={deepseek.id} size={15} />}
                title={deepseek.name}
                disabled={linkPi.isPending}
                onClick={() => onPick({ provider: deepseek, method: "api_key" })}
              />
            )}
            <MoreRow mark={<Icon icon={IconKey1} size={15} />} title={t("setup.signInOther")} disabled={linkPi.isPending} onClick={() => setAll(true)} />
          </div>
        </div>
      </div>
      {all && (
        <ModelLoginDialog
          client={client}
          providers={list.providers}
          onClose={() => setAll(false)}
          onSignedIn={() => {
            void listQuery.refetch();
            onChanged();
          }}
        />
      )}
    </>
  );
}

export type PickedSignIn = Pick<FeaturedSignIn, "provider" | "method">;
export interface SignInHead {
  readonly title: string;
  readonly intro?: string;
}

/** What people call the account they have; brand names, the same in every language. */
const PLAN_NAMES: Record<FeaturedPlan, string> = { claude: "Claude", chatgpt: "ChatGPT", gemini: "Gemini" };

/** One account's sign-in, in the place of the list; the page's title, its way back and this leave together. */
export function SignInPane({
  client,
  picked,
  onHead,
  onSignedIn,
}: {
  client: GookoClient;
  picked: PickedSignIn;
  onHead: (head: SignInHead) => void;
  onSignedIn: () => void;
}) {
  const flow = useModelLogin(client, onSignedIn, picked);
  const { title, intro } = useLoginHead(flow);
  // Before the paint: the page's title is never blank or the last step's.
  useLayoutEffect(() => onHead({ title, intro }), [onHead, title, intro]);
  const action = useLoginAction(flow, onboarding.cta);
  return (
    <div {...stylex.props(picked.method === "oauth" && styles.pane)}>
      <ModelLoginSteps flow={flow} action={action && <div {...stylex.props(onboarding.actions)}>{action}</div>} />
    </div>
  );
}

/** One of the ways in most people never need: a line, not a card. */
function MoreRow({ mark, title, busy = false, disabled, onClick }: { mark: ReactNode; title: string; busy?: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} {...stylex.props(styles.moreRow)}>
      <span {...stylex.props(styles.moreMark)} aria-hidden="true">
        {busy ? <Spinner size={13} /> : mark}
      </span>
      {title}
    </button>
  );
}

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;
const rise = stylex.keyframes({ from: { opacity: 0, transform: "translateY(6px)" }, to: { opacity: 1, transform: "none" } });

const styles = stylex.create({
  // One card for the three: they are answers to one question. A plain ground without an edge, as every card of setup.
  list: {
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    borderRadius: radii.lg,
    backgroundColor: colors.tray,
  },
  rise: {
    animationName: { default: rise, [REDUCED_MOTION]: "none" },
    animationDuration: motion.panel,
    animationTimingFunction: layout.ease,
    animationFillMode: "backwards",
  },
  failed: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingBlock: 10,
    paddingInline: 14,
  },
  row: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: 14,
    width: "100%",
    minHeight: 48,
    paddingBlock: 12,
    paddingInline: 16,
    borderWidth: 0,
    backgroundColor: { default: "transparent", ":hover:not(:disabled)": colors.trayHover, ":active:not(:disabled)": colors.select },
    color: colors.strong,
    textAlign: "start",
    outlineOffset: -2,
    transitionProperty: "background-color",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
    // From the names on, as in a settings list.
    "::before": {
      content: { default: '""', ":first-child": "none" },
      position: "absolute",
      top: 0,
      insetInlineStart: 50,
      insetInlineEnd: 0,
      height: "0.5px",
      backgroundColor: colors.line,
    },
  },
  rowText: { display: "flex", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", columnGap: 12, flex: 1, minWidth: 0 },
  text: { display: "flex", flexDirection: "column", gap: 1, flex: 1, minWidth: 0 },
  title: { fontSize: 13, lineHeight: "20px", fontWeight: 500, color: colors.strong, overflowWrap: "anywhere" },
  desc: { fontSize: 13, lineHeight: "20px", color: colors.muted, overflowWrap: "anywhere" },
  chevron: {
    flexShrink: 0,
    color: colors.hint,
    transform: { default: null, [stylex.when.ancestor(":hover")]: "translateX(2px)" },
    transitionProperty: "transform",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  more: { display: "flex", flexDirection: "column", minHeight: 0, overflow: "hidden" },
  moreRow: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    gap: 14,
    height: 36,
    paddingInline: 16,
    borderWidth: 0,
    borderRadius: radii.md,
    backgroundColor: { default: "transparent", ":hover:not(:disabled)": colors.hover, ":active:not(:disabled)": colors.select },
    fontSize: 13,
    color: colors.ink,
    textAlign: "start",
    outlineOffset: -2,
    transitionProperty: "background-color",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  // Right under its toggle, which stays where it was pressed.
  fold: { marginTop: -12 },
  // As wide as the list's logos, so the names line up with theirs.
  moreMark: { display: "grid", flexShrink: 0, placeItems: "center", width: 20, color: colors.muted },
  foot: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 },
  // As tall as the row, its button and the way out from the start: they come a moment later, and the page is centered.
  pane: { minHeight: 144 },
  toggle: { gap: 4, fontSize: 13, lineHeight: "20px" },
});
