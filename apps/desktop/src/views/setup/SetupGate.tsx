// Shows first-run setup instead of the workspace while the server says steps are due, to the owner only. Asked once
// per connection; a working install answers with none and the workspace stays. Git is installed on the host only.

import * as stylex from "@stylexjs/stylex";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { toast } from "@/components/ui/Toaster";
import type { SetupStatus } from "../../../../../src/setup/types.ts";
import { type GookoClient, useClient } from "../../client.ts";
import { providerLabel } from "../../components/ProviderMark.tsx";
import { useHostPlace } from "../../hostPlace.ts";
import { useT } from "../../i18n.ts";
import { forgetModels } from "../../models.ts";
import { styles as onboarding } from "../Onboarding.styles.ts";
import { OnboardingHead, OnboardingShell } from "../onboarding/OnboardingShell.tsx";
import { accountName } from "../settings/loginFlow.ts";
import { modelAuthQuery, settingsKeys } from "../settings/queries.ts";
import { setupStyles } from "./FirstRunSetup.styles.ts";
import { useSetup } from "./loadSetup.ts";
import { modelStage } from "./modelStage.ts";
import { SignInFoot } from "./SignInFoot.tsx";
import { SignInSkeleton } from "./SignInSkeleton.tsx";
import { onReopenSetup, STEP_TITLES } from "./setupSteps.ts";

const FIRST_CHECK_WAIT_MS = 4000;
/** A quick answer never shows the page that waits for it. */
const SLOW_MS = 150;

export function SetupGate({
  client,
  connected,
  waitForFirstCheck = false,
  hostStep,
  children,
}: {
  client: GookoClient;
  connected: boolean;
  /** True right after pairing in this window: wait briefly for `setup_status` instead of flashing the workspace first. */
  waitForFirstCheck?: boolean;
  /** The way to the computer had a page of its own, which setup counts as its first step. */
  hostStep: boolean;
  children: ReactNode;
}) {
  const t = useT();
  // The role goes with the connection; setup keeps its place while that comes back.
  const role = useClient(client, () => client.selfInfo?.user?.role);
  const lastRole = useRef(role);
  if (role) lastRole.current = role;
  const owner = lastRole.current === "owner";
  const { isLocal, host: hostName } = useHostPlace(client);
  const remote = !isLocal;
  const [status, setStatus] = useState<SetupStatus | undefined>();
  const [checked, setChecked] = useState(false);
  const [later, setLater] = useState(false);
  // Settings' checklist asks for setup again.
  const [asked, setAsked] = useState(0);
  const reopened = useRef(0);
  const connectedRef = useRef(connected);
  connectedRef.current = connected;
  useEffect(
    () =>
      onReopenSetup(() => {
        if (connectedRef.current) setAsked((n) => n + 1);
        else toast.error(t("status.offline"));
      }),
    [t],
  );
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!connected || !owner) return;
    let current = true;
    void client.request<SetupStatus>("setup_status").then(
      (next) => {
        if (!current) return;
        setStatus(next);
        setChecked(true);
        // Opened again with what is true now, not with the steps it was left at.
        if (reopened.current !== asked) setLater(false);
        reopened.current = asked;
        queryClient.setQueryData(settingsKeys.setup, next);
      },
      // No answer (the connection dropped): stop holding the gate and surface the error when explicitly reopened.
      (reason) => {
        if (current) setChecked(true);
        // Said now and over with: it must not open by itself once the connection is back.
        if (reopened.current === asked) return;
        reopened.current = asked;
        toast.error(reason instanceof Error ? reason.message : String(reason));
      },
    );
    return () => {
      current = false;
    };
  }, [client, connected, owner, asked, queryClient]);

  // A sign-in or a new default model: the workspace asks for the models anew when it comes back.
  const onStatus = useCallback(
    (next: SetupStatus) => {
      forgetModels();
      setStatus(next);
      queryClient.setQueryData(settingsKeys.setup, next);
    },
    [queryClient],
  );
  // Only what says how the model step is getting on: a test that failed on the network makes that step due, and its own
  // page says so first. Once a model answers there is nothing left to do here: straight to the conversation, where Gooko
  // says hello by itself.
  const onModel = useCallback(
    (next: SetupStatus) => {
      if (!modelStage(next)) {
        const provider = next.models.main.split("/")[0] ?? "";
        toast.success(t("setup.connected", { name: accountName({ id: provider, name: providerLabel(provider) }, "oauth") }));
        return onStatus(next);
      }
      const { models, lastTest, firstModel, answeredBefore } = next;
      setStatus((prev) => prev && { ...prev, models, lastTest, firstModel, answeredBefore });
      queryClient.setQueryData(settingsKeys.setup, next);
    },
    [onStatus, queryClient, t],
  );
  const onLater = useCallback(() => {
    forgetModels();
    setLater(true);
  }, []);

  // Back to the welcome screen, to choose again. Leaving this computer's own server costs nothing: "Get started" returns
  // to it. Another computer would want a new pairing link, so there it is left in Settings.
  const [leaving, setLeaving] = useState(false);
  const leaveHost = useCallback(async () => {
    setLeaving(true);
    try {
      await client.unpair();
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
      setLeaving(false);
    }
  }, [client]);
  const leaveForLater = useCallback(() => {
    // Nobody is here to ask: where only the person could pick the model, the server does.
    void client.request("setup_skip", { step: "model" }).catch(() => undefined);
    onLater();
  }, [client, onLater]);
  const onLeave = asked > 0 ? leaveForLater : remote ? undefined : () => void leaveHost();

  // The first page's list is asked for along with the step, not after it.
  useEffect(() => {
    if (waitForFirstCheck && connected && owner) void queryClient.query(modelAuthQuery(client)).catch(() => undefined);
  }, [waitForFirstCheck, connected, owner, queryClient, client]);
  const steps = (status?.steps ?? []).filter((step) => step !== "git" || isLocal);
  const due = owner && !later && status !== undefined && steps.length > 0;
  const FirstRunSetup = useSetup(due);
  const waiting = (waitForFirstCheck && !checked) || (due && !FirstRunSetup);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, [waiting]);

  // Held only briefly: a host that doesn't answer shows the workspace and its connection state, not an empty page.
  useEffect(() => {
    if (!waitForFirstCheck || checked) return;
    const timer = setTimeout(() => setChecked(true), FIRST_CHECK_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waitForFirstCheck, checked]);

  // Between pairing and the first step: the same page, its picture already showing the host as done. An answer that takes
  // longer finds the account page there, which the first step nearly always is, with only its list still to come.
  const handoff = (
    <OnboardingShell
      stage={hostStep ? { at: 2, of: 3 } : { at: 1, of: 2 }}
      preview={{ remote, host: "done", account: "pending" }}
      onBack={onLeave}
      backDisabled={leaving}
      offline={status !== undefined && !connected}
    >
      {slow ? (
        <div {...stylex.props(setupStyles.step)}>
          <OnboardingHead title={t(STEP_TITLES.model)} subtitle={remote ? t("setup.modelDescRemote", { host: hostName }) : t("setup.modelDesc")} />
          <div {...stylex.props(onboarding.pane)}>
            <SignInSkeleton />
            <SignInFoot onLater={leaveForLater} />
          </div>
        </div>
      ) : undefined}
    </OnboardingShell>
  );
  if (waitForFirstCheck && !later && !checked && (!connected || owner)) {
    return handoff;
  }
  if (!due) return children;
  if (!FirstRunSetup) return handoff;
  return (
    <FirstRunSetup
      client={client}
      status={status}
      steps={steps}
      hostStep={hostStep}
      onStatus={onStatus}
      onModel={onModel}
      connected={connected}
      onLater={onLater}
      still={slow}
      onLeave={onLeave}
      leaving={leaving}
    />
  );
}
