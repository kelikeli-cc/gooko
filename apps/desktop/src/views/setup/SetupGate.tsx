// Shows first-run setup instead of the workspace while the server says steps are due, to the owner only. Asked once
// per connection; a working install answers with none and the workspace stays. Git is installed on the host only.

import * as stylex from "@stylexjs/stylex";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { toast } from "@/components/ui/Toaster";
import type { SetupStatus } from "../../../../../src/setup/types.ts";
import { type GookoClient, useClient } from "../../client.ts";
import { useHostPlace } from "../../hostPlace.ts";
import { useT } from "../../i18n.ts";
import { resetModels } from "../../models.ts";
import { styles as onboarding } from "../Onboarding.styles.ts";
import { OnboardingHead, OnboardingShell } from "../onboarding/OnboardingShell.tsx";
import { modelAuthQuery } from "../settings/queries.ts";
import { setupStyles } from "./FirstRunSetup.styles.ts";
import { useSetup } from "./loadSetup.ts";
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
  hostStep = false,
  children,
}: {
  client: GookoClient;
  connected: boolean;
  /** True right after pairing in this window: wait briefly for `setup_status` instead of flashing the workspace first. */
  waitForFirstCheck?: boolean;
  /** The computer was a step of its own just now, so the account is the second. */
  hostStep?: boolean;
  children: ReactNode;
}) {
  const t = useT();
  const owner = useClient(client, () => client.selfInfo?.user?.role === "owner");
  const isLocal = useClient(client, () => client.isLocal);
  // Not known for a moment after pairing: said only once it is.
  const { host: hostName } = useHostPlace(client);
  const remote = useClient(client, () => Boolean(client.selfInfo ?? client.connection) && !client.isLocal);
  const [status, setStatus] = useState<SetupStatus | undefined>();
  const [checked, setChecked] = useState(false);
  const [later, setLater] = useState(false);
  // Settings' checklist asks for setup again.
  const [asked, setAsked] = useState(0);
  useEffect(
    () =>
      onReopenSetup(() => {
        setLater(false);
        setAsked((n) => n + 1);
      }),
    [],
  );

  useEffect(() => {
    if (!connected || !owner) return;
    let current = true;
    void client.request<SetupStatus>("setup_status").then(
      (next) => {
        if (!current) return;
        setStatus(next);
        setChecked(true);
      },
      // No answer (the connection dropped): stop holding the gate and surface the error when explicitly reopened.
      (reason) => {
        if (!current) return;
        setChecked(true);
        if (asked > 0) toast.error(reason instanceof Error ? reason.message : String(reason));
      },
    );
    return () => {
      current = false;
    };
  }, [client, connected, owner, asked]);

  // A sign-in or a new default model: the workspace asks for the models again when it comes back.
  const onStatus = useCallback((next: SetupStatus) => {
    resetModels();
    setStatus(next);
  }, []);
  const onLater = useCallback(() => {
    resetModels();
    setLater(true);
  }, []);

  // Back to the welcome screen, to choose again. Leaving this computer's own server costs nothing: "Get started" returns
  // to it. Another computer would want a new pairing link, so there it is left in Settings.
  const leaveHost = useCallback(async () => {
    try {
      await client.unpair();
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    }
  }, [client]);

  // The first page's list is asked for along with the step, not after it.
  const queryClient = useQueryClient();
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
      onBack={remote ? undefined : () => void leaveHost()}
    >
      {slow ? (
        <div {...stylex.props(setupStyles.step)}>
          <OnboardingHead title={t(STEP_TITLES.model)} subtitle={remote ? t("setup.modelDescRemote", { host: hostName }) : t("setup.modelDesc")} />
          <div {...stylex.props(onboarding.pane)}>
            <SignInSkeleton />
            <SignInFoot onLater={onLater} />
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
      onLater={onLater}
      still={slow}
      onLeave={asked > 0 ? onLater : isLocal ? leaveHost : undefined}
    />
  );
}
