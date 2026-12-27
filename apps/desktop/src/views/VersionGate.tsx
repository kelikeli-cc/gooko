// The page in place of the workspace while this app and the server are of two versions (src/protocolCompat.ts): which one
// to update, with only that one's update. The workspace comes back by itself once the server says hello in this version.

import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { TextButton } from "@/components/ui/TextButton";
import { type GookoClient, useClient } from "../client.ts";
import { useClock } from "../clock.ts";
import { checkForDesktopUpdate, useDesktopUpdate } from "../desktopUpdate.ts";
import { useHostPlace } from "../hostPlace.ts";
import { useT } from "../i18n.ts";
import { OnboardingHead, OnboardingShell } from "./onboarding/OnboardingShell.tsx";
import { AppUpdateRows } from "./settings/AppUpdateRows.tsx";
import { DisconnectDialog } from "./settings/DisconnectDialog.tsx";
import { DEFAULT_BY, ServerUpdateRow, useServerUpdate } from "./settings/ServerUpdateRow.tsx";
import { settingsStyles } from "./settings/settings.styles.ts";

/** The app starts its own server's update 5 s after it opened (electron/server-install.ts). */
const OWN_SERVER_STARTS_MS = 15_000;

export function VersionGate({ client, connected, children }: { client: GookoClient; connected: boolean; children: ReactNode }) {
  const compat = useClient(client, () => client.compat);
  if (compat === "ok") return children;
  return <OtherVersion client={client} connected={connected} appOlder={compat === "appOlder"} />;
}

function OtherVersion({ client, connected, appOlder }: { client: GookoClient; connected: boolean; appOlder: boolean }) {
  const t = useT();
  const [disconnecting, setDisconnecting] = useState(false);
  return (
    <OnboardingShell offline={!connected}>
      {appOlder ? <AppOlder /> : <ServerOlder client={client} />}
      <div>
        <TextButton size="md" onClick={() => setDisconnecting(true)}>
          {t("devices.disconnectTitle")}
        </TextButton>
      </div>
      <DisconnectDialog client={client} connected={connected} open={disconnecting} onOpenChange={setDisconnecting} />
    </OnboardingShell>
  );
}

function AppOlder() {
  const t = useT();
  const update = useDesktopUpdate();
  useEffect(() => void checkForDesktopUpdate(true), []);
  return (
    <>
      <OnboardingHead title={t("compat.appOlder")} subtitle={t("compat.appOlderDesc")} />
      {update && (
        <section {...stylex.props(settingsStyles.card)} aria-label={t("update.sectionTitle")}>
          <AppUpdateRows update={update} notes={false} />
        </section>
      )}
    </>
  );
}

function ServerOlder({ client }: { client: GookoClient }) {
  const t = useT();
  const { isLocal, host } = useHostPlace(client);
  const clock = useClock();
  // The role goes with the connection, which drops while the server restarts for the update started here.
  const role = useClient(client, () => client.selfInfo?.user?.role);
  const lastRole = useRef(role);
  if (role) lastRole.current = role;
  const admin = lastRole.current === "owner";
  // The app brings the server it installed here along by itself, soon after it starts.
  const [soon, setSoon] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setSoon(false), OWN_SERVER_STARTS_MS);
    return () => clearTimeout(timer);
  }, []);
  const local = useQuery({
    queryKey: ["local-server"],
    queryFn: async () => (await client.localStatus()) ?? null,
    enabled: isLocal,
    refetchInterval: 2_000,
  });
  const byItself = isLocal && (local.isPending || local.data?.updating === true || (soon && local.data?.install === "app"));
  const update = useServerUpdate(client, admin);
  // Its own row, once it answers, says how far the update is; a server from before protocol 20 cannot.
  if (byItself && !(update.state && update.shown))
    return <OnboardingHead title={t("compat.serverUpdating")} subtitle={t("compat.serverUpdatingDesc", { time: clock.value(DEFAULT_BY) })} />;
  const byHand = isLocal ? t("compat.serverOlderHereDesc") : t("compat.serverOlderHereDescRemote", { host });
  const what = !admin ? t("compat.serverOlderMemberDesc") : update.shown ? t("compat.serverOlderOwnerDesc") : byHand;
  return (
    <>
      <OnboardingHead title={t("compat.serverOlder")} subtitle={what} />
      {admin && update.shown && (
        <section {...stylex.props(settingsStyles.card)} aria-label={t("update.sectionTitle")}>
          <ServerUpdateRow client={client} update={update} divided={false} />
        </section>
      )}
    </>
  );
}
