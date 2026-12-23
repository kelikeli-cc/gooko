// Shows first-run setup instead of the workspace while the server says steps are due, to the owner only. Asked once
// per connection; a working install answers with none and the workspace stays. Git is installed on the host only.

import { lazy, type ReactNode, Suspense, useCallback, useEffect, useState } from "react";
import { Loading } from "@/components/ui/Skeleton";
import { Spinner } from "@/components/ui/Spinner";
import { toast } from "@/components/ui/Toaster";
import type { SetupStatus } from "../../../../../src/setup/types.ts";
import { type GookoClient, useClient } from "../../client.ts";
import { resetModels } from "../../models.ts";
import { shellStyles } from "../onboarding/OnboardingShell.styles.ts";
import { OnboardingShell } from "../onboarding/OnboardingShell.tsx";
import { onReopenSetup } from "./setupSteps.ts";

const FIRST_CHECK_WAIT_MS = 4000;

const FirstRunSetup = lazy(() => import("./FirstRunSetup.tsx").then((m) => ({ default: m.FirstRunSetup })));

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
  const owner = useClient(client, () => client.selfInfo?.user?.role === "owner");
  const isLocal = useClient(client, () => client.isLocal);
  // Not known for a moment after pairing: said only once it is.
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

  // Held only briefly: a host that doesn't answer shows the workspace and its connection state, not an empty page.
  useEffect(() => {
    if (!waitForFirstCheck || checked) return;
    const timer = setTimeout(() => setChecked(true), FIRST_CHECK_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waitForFirstCheck, checked]);

  // Between pairing and the first step: the same page, its picture already showing the host as done.
  // A slow answer shows that something is under way.
  const handoff = (
    <OnboardingShell stage={hostStep ? { at: 2, of: 3 } : { at: 1, of: 2 }} preview={{ remote, host: "done", account: "pending" }}>
      <Loading xstyle={shellStyles.waiting}>
        <Spinner size={16} />
      </Loading>
    </OnboardingShell>
  );
  if (waitForFirstCheck && !later && !checked && (!connected || owner)) {
    return handoff;
  }
  const steps = (status?.steps ?? []).filter((step) => step !== "git" || isLocal);
  if (!owner || later || !status || steps.length === 0) return children;
  return (
    <Suspense fallback={handoff}>
      <FirstRunSetup
        client={client}
        status={status}
        steps={steps}
        hostStep={hostStep}
        onStatus={onStatus}
        onLater={onLater}
        onLeave={asked > 0 ? onLater : isLocal ? leaveHost : undefined}
      />
    </Suspense>
  );
}
