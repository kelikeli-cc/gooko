// The model step while no one is signed in: the three accounts most people have, each one click from its sign-in. The
// rest (the host's own Pi sign-ins, Copilot, other providers and API keys) is folded under them.

import * as stylex from "@stylexjs/stylex";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { toast } from "@/components/ui/Toaster";
import { IconChevronRightMedium, IconConsole, IconKey1 } from "@/icons/central";
import { colors, layout, motion, radii, shadows } from "@/theme/tokens.stylex";
import type { GookoClient } from "../../client.ts";
import { ProviderMark } from "../../components/ProviderMark.tsx";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { styles as onboarding } from "../Onboarding.styles.ts";
import { ModelLoginDialog } from "../settings/ModelLoginDialog.tsx";
import type { ModelAuthList, ModelProvider } from "../settings/modelAuthTypes.ts";
import { errorText, settingsKeys } from "../settings/queries.ts";
import { CardSkeleton } from "../settings/SettingsSkeletons.tsx";
import { type FeaturedPlan, featuredSignIns } from "./featuredSignIns.ts";

export function SignInChoices({ client, onChanged, onLater, leaving }: { client: GookoClient; onChanged: () => void; onLater: () => void; leaving: boolean }) {
  const t = useT();
  const queryClient = useQueryClient();
  const listQuery = useQuery({
    queryKey: settingsKeys.modelAuth,
    queryFn: () => client.request<ModelAuthList>("model_auth", { action: "list" }),
  });
  const list = listQuery.data;
  /** The sign-in dialog: on this provider's way in right away, or on the whole list. */
  const [dialog, setDialog] = useState<{ provider?: ModelProvider; method?: "oauth" | "api_key" }>();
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

  const copilot = list.providers.find((p) => p.id === "github-copilot" && p.oauth);
  return (
    <>
      <div {...stylex.props(styles.list)}>
        {featuredSignIns(list.providers).map(({ plan, provider, method }, i) => (
          <Choice
            key={plan}
            order={i}
            mark={<ProviderMark provider={provider.id} size={18} />}
            title={PLAN_NAMES[plan]}
            description={t(`setup.signIn.${plan}`)}
            disabled={linkPi.isPending}
            onClick={() => setDialog({ provider, method })}
          />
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
        <Button variant="ghost" xstyle={[onboarding.leave, styles.later]} loading={leaving} onClick={onLater}>
          {t("setup.later")}
        </Button>
      </div>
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
          {copilot && (
            <MoreRow
              mark={<ProviderMark provider={copilot.id} size={15} />}
              title={copilot.name}
              disabled={linkPi.isPending}
              onClick={() => setDialog({ provider: copilot, method: "oauth" })}
            />
          )}
          <MoreRow mark={<Icon icon={IconKey1} size={15} />} title={t("setup.signInOther")} disabled={linkPi.isPending} onClick={() => setDialog({})} />
        </div>
      </div>
      {dialog && (
        <ModelLoginDialog
          client={client}
          providers={list.providers}
          initial={dialog.provider}
          startWith={dialog.method}
          onClose={() => setDialog(undefined)}
          onSignedIn={() => {
            void listQuery.refetch();
            onChanged();
          }}
        />
      )}
    </>
  );
}

/** What people call the account they have; brand names, the same in every language. */
const PLAN_NAMES: Record<FeaturedPlan, string> = { claude: "Claude", chatgpt: "ChatGPT", gemini: "Gemini" };

function Choice({
  order,
  mark,
  title,
  description,
  disabled,
  onClick,
}: {
  order: number;
  mark: ReactNode;
  title: string;
  description: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" data-shot="ob-sign-in" disabled={disabled} onClick={onClick} {...stylex.props(styles.row, stylex.defaultMarker(), ORDER[order])}>
      <span {...stylex.props(styles.mark)} aria-hidden="true">
        {mark}
      </span>
      <span {...stylex.props(styles.text)}>
        <span {...stylex.props(styles.title)}>{title}</span>
        <span {...stylex.props(styles.desc)}>{description}</span>
      </span>
      <Icon icon={IconChevronRightMedium} size={14} className={stylex.props(styles.chevron).className} />
    </button>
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
  list: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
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
    display: "flex",
    alignItems: "center",
    gap: 14,
    width: "100%",
    minHeight: 60,
    paddingBlock: 10,
    paddingInlineStart: 12,
    paddingInlineEnd: 16,
    borderWidth: 0,
    borderRadius: radii.md,
    backgroundColor: { default: colors.tray, ":hover:not(:disabled)": colors.trayHover },
    color: colors.strong,
    textAlign: "start",
    // One after another, quickly: the eye goes down the three of them.
    animationName: { default: rise, [REDUCED_MOTION]: "none" },
    animationDuration: motion.panel,
    animationTimingFunction: layout.ease,
    animationFillMode: "backwards",
    transitionProperty: "background-color",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  mark: {
    display: "grid",
    flexShrink: 0,
    placeItems: "center",
    width: 36,
    height: 36,
    borderRadius: radii.sm,
    backgroundColor: colors.card,
    boxShadow: shadows.card,
    color: colors.ink,
  },
  text: { display: "flex", flexDirection: "column", gap: 1, flex: 1, minWidth: 0 },
  title: { fontSize: 14, lineHeight: "20px", fontWeight: 500, color: colors.strong, overflowWrap: "anywhere" },
  desc: { fontSize: 12.5, lineHeight: "18px", color: colors.muted, overflowWrap: "anywhere" },
  chevron: {
    flexShrink: 0,
    color: colors.hint,
    transform: { default: null, [stylex.when.ancestor(":hover")]: "translateX(2px)" },
    transitionProperty: "transform",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  second: { animationDelay: "40ms" },
  third: { animationDelay: "80ms" },
  more: { display: "flex", flexDirection: "column", minHeight: 0, overflow: "hidden" },
  moreRow: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    gap: 14,
    height: 36,
    paddingInline: 12,
    borderWidth: 0,
    borderRadius: radii.md,
    backgroundColor: { default: "transparent", ":hover:not(:disabled)": colors.hover },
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
  // As wide as the cards' tiles, so the names line up with theirs.
  moreMark: { display: "grid", flexShrink: 0, placeItems: "center", width: 36, color: colors.muted },
  foot: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 },
  toggle: { gap: 4, fontSize: 13, lineHeight: "20px" },
  later: { height: 32, marginInlineEnd: -10 },
});

const ORDER = [undefined, styles.second, styles.third];
