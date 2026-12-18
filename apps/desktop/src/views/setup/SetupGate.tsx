// Shows first-run setup instead of the workspace while the server says steps are due, to the owner only. Asked once
// per connection; a working install answers with none and the workspace stays. Git is installed on the host only.

import { lazy, type ReactNode, Suspense, useCallback, useEffect, useState } from "react";
import type { SetupStatus } from "../../../../../src/setup/types.ts";
import { type GookoClient, useClient } from "../../client.ts";
import { resetModels } from "../../models.ts";
import { onReopenSetup } from "./setupSteps.ts";

const FirstRunSetup = lazy(() => import("./FirstRunSetup.tsx").then((m) => ({ default: m.FirstRunSetup })));

export function SetupGate({ client, connected, children }: { client: GookoClient; connected: boolean; children: ReactNode }) {
  const owner = useClient(client, () => client.selfInfo?.user?.role === "owner");
  const isLocal = useClient(client, () => client.isLocal);
  const [status, setStatus] = useState<SetupStatus | undefined>();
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

  // biome-ignore lint/correctness/useExhaustiveDependencies: `asked` asks again
  useEffect(() => {
    if (!connected || !owner) return;
    let current = true;
    void client.request<SetupStatus>("setup_status").then(
      (next) => current && setStatus(next),
      // No answer (the connection dropped): asked again on the next connect.
      () => undefined,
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

  const steps = (status?.steps ?? []).filter((step) => step !== "git" || isLocal);
  if (!owner || later || !status || steps.length === 0) return children;
  return (
    <Suspense fallback={null}>
      <FirstRunSetup client={client} status={status} steps={steps} onStatus={onStatus} onLater={onLater} />
    </Suspense>
  );
}
