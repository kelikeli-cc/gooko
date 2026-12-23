// The model step while no one is signed in: the three accounts most people have, each one click from its sign-in, which
// takes this page's place (SignInPane). The rest (DeepSeek, the host's own Pi sign-ins, other providers and API keys) is
// folded under them.

import * as stylex from "@stylexjs/stylex";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useLayoutEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { toast } from "@/components/ui/Toaster";
import { IconChevronRightMedium, IconConsole, IconKey1 } from "@/icons/central";
import type { GookoClient } from "../../client.ts";
import { ProviderMark } from "../../components/ProviderMark.tsx";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { styles as onboarding } from "../Onboarding.styles.ts";
import { ModelLoginDialog } from "../settings/ModelLoginDialog.tsx";
import { ModelLoginSteps, useLoginAction, useLoginHead } from "../settings/ModelLoginSteps.tsx";
import type { ModelAuthList } from "../settings/modelAuthTypes.ts";
import { errorText, modelAuthQuery, settingsKeys } from "../settings/queries.ts";
import { useModelLogin } from "../settings/useModelLogin.ts";
import { type FeaturedPlan, type FeaturedSignIn, featuredSignIns } from "./featuredSignIns.ts";
import { signInStyles as styles } from "./SignInChoices.styles.ts";
import { SignInFoot } from "./SignInFoot.tsx";
import { SignInSkeleton } from "./SignInSkeleton.tsx";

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
  const listQuery = useQuery(modelAuthQuery(client));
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

  const deepseek = list?.providers.find((p) => p.id === "deepseek" && p.apiKey);
  return (
    <>
      {list ? (
        <div {...stylex.props(styles.list)}>
          <div {...stylex.props(styles.appear)}>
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
        </div>
      ) : listQuery.isError ? (
        <div {...stylex.props(styles.list, styles.failed)}>
          <span {...stylex.props(styles.text)}>
            <span {...stylex.props(styles.title)}>{t("modelAuth.loadFailed")}</span>
            <span {...stylex.props(styles.desc)}>{errorText(listQuery.error)}</span>
          </span>
          <Button size="sm" variant="secondary" onClick={() => void listQuery.refetch()}>
            {t("settings.retry")}
          </Button>
        </div>
      ) : (
        <SignInSkeleton />
      )}
      <SignInFoot open={more} onToggle={list && (() => setMore((open) => !open))} onLater={onLater} leaving={leaving}>
        {deepseek && (
          <MoreRow
            mark={<ProviderMark provider={deepseek.id} size={15} />}
            title={deepseek.name}
            disabled={linkPi.isPending}
            onClick={() => onPick({ provider: deepseek, method: "api_key" })}
          />
        )}
        {list?.piLink.available && !list.piLink.linked && (
          <MoreRow
            mark={<Icon icon={IconConsole} size={15} />}
            title={t("setup.signInPi")}
            busy={linkPi.isPending}
            disabled={linkPi.isPending}
            onClick={() => linkPi.mutate()}
          />
        )}
        <MoreRow mark={<Icon icon={IconKey1} size={15} />} title={t("setup.signInOther")} disabled={linkPi.isPending} onClick={() => setAll(true)} />
      </SignInFoot>
      {all && list && (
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
