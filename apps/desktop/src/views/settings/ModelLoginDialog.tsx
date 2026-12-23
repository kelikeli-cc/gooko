// Signing in to a model provider (`model_auth`) in a dialog: pick a provider and a way in, then what the sign-in asks
// (ModelLoginSteps). The server runs Pi's login; useModelLogin follows it.

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import gookoAvatarUrl from "../../assets/gooko-avatar.svg";
import type { GookoClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { IntegrationPicker, type ProviderChoice } from "./IntegrationPicker.tsx";
import type { LoginMethod } from "./loginFlow.ts";
import { ModelLoginSteps, useLoginAction, useLoginHead } from "./ModelLoginSteps.tsx";
import { type ModelProvider, planName } from "./modelAuthTypes.ts";
import { useHasOtherPeople } from "./useHasOtherPeople.ts";
import { useModelLogin } from "./useModelLogin.ts";

/** Wide enough for the provider list beside the picked one; a sign-in itself needs less. */
const LIST_WIDTH = 760;
const LOGIN_WIDTH = 440;

export function ModelLoginDialog({
  client,
  providers,
  initial,
  onClose,
  onSignedIn,
}: {
  client: GookoClient;
  providers: readonly ModelProvider[];
  /** This provider (sign in again): picked in the list, or its one way in started right away; none: choose one first. */
  initial?: ModelProvider;
  onClose: () => void;
  onSignedIn: () => void;
}) {
  const t = useT();
  const hasOthers = useHasOtherPeople(client);
  const direct: LoginMethod | undefined = initial && (initial.oauth && initial.apiKey ? undefined : initial.oauth ? "oauth" : "api_key");
  const flow = useModelLogin(client, onSignedIn, initial && direct && { provider: initial, method: direct });
  /** The provider last picked in the list, picked again on the way back to it. */
  const [picked, setPicked] = useState(initial?.id);
  const choose = (target: ModelProvider, how: LoginMethod) => {
    setPicked(target.id);
    flow.start(target, how);
  };
  const byId = (id: string) => providers.find((p) => p.id === id);

  const close = () => {
    flow.leave();
    onClose();
  };

  const choices = useMemo<ProviderChoice[]>(
    () =>
      providers
        .filter((p) => p.oauth || p.apiKey)
        .sort((a, b) => Number(Boolean(b.oauth?.subscription)) - Number(Boolean(a.oauth?.subscription)) || a.name.localeCompare(b.name))
        .map((p) => {
          const plan = planName(p);
          return {
            id: p.id,
            name: p.name,
            plan: plan ?? (p.oauth?.subscription ? t("modelAuth.subscription") : p.apiKey ? t("modelAuth.withKey") : t("modelAuth.withAccount")),
            kind: p.oauth?.subscription
              ? p.apiKey
                ? t("modelAuth.planOrKey")
                : t("modelAuth.subscription")
              : p.apiKey
                ? t("modelAuth.withKey")
                : t("modelAuth.withAccount"),
            description: p.configured
              ? t(hasOthers ? "modelAuth.descSignedIn" : "modelAuth.descSignedInSolo")
              : t(hasOthers ? "modelAuth.descAvailable" : "modelAuth.descAvailableSolo", { name: p.name }),
            ways: [
              p.oauth && (plan ? t("modelAuth.wayPlan", { plan }) : (p.oauth.label ?? t("modelAuth.withAccount"))),
              p.apiKey && t("modelAuth.wayKey"),
            ].filter((way): way is string => Boolean(way)),
            connected: p.configured,
          };
        }),
    [providers, t, hasOthers],
  );

  const head = useLoginHead(flow);
  const action = useLoginAction(flow);
  const footer =
    flow.step === "done" ? (
      <Button variant="primary" onClick={close}>
        {t("modelAuth.done")}
      </Button>
    ) : flow.provider ? (
      <>
        <Button variant="secondary" onClick={flow.reset}>
          {t("common.back")}
        </Button>
        {action}
      </>
    ) : undefined;

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && close()}
      title={head.title}
      description={head.intro}
      width={flow.provider ? LOGIN_WIDTH : LIST_WIDTH}
      flush={!flow.provider}
      closeLabel={t("common.close")}
      footer={footer}
    >
      {flow.provider ? (
        <ModelLoginSteps flow={flow} />
      ) : (
        <IntegrationPicker
          items={choices}
          appName="Gooko"
          appIcon={<img src={gookoAvatarUrl} alt="" width={44} height={44} />}
          initial={picked}
          primary={(item) => {
            const target = byId(item.id);
            const plan = target ? planName(target) : undefined;
            return {
              label: !target?.oauth
                ? t("modelAuth.addKey")
                : plan
                  ? t("modelAuth.signInWith", { name: plan })
                  : (target.oauth.label ?? t("modelAuth.withAccount")),
              onClick: () => target && choose(target, target.oauth ? "oauth" : "api_key"),
            };
          }}
          secondary={(item) => {
            const target = byId(item.id);
            return target?.oauth && target.apiKey ? { label: t("modelAuth.useKey"), onClick: () => choose(target, "api_key") } : undefined;
          }}
          text={{
            search: t("modelAuth.search"),
            connected: t("modelAuth.signedIn"),
            available: t("modelAuth.available"),
            count: (count, total) => t("modelAuth.pickerCount", { count, total }),
            move: t("modelAuth.keyMove"),
            enter: t("modelAuth.keySignIn"),
            empty: t("modelAuth.noMatch"),
          }}
        />
      )}
    </Dialog>
  );
}
