// The computer Gooko runs on, as this window says it: the one in front of the person ("this computer"), or another one
// by its name. "This computer" is never the other one, so a sentence about the host has a wording for each.
import { type GookoClient, useClient } from "./client.ts";
import { friendlyDeviceName } from "./deviceName.ts";
import { useT } from "./i18n.ts";

export function useHostPlace(client: GookoClient): {
  readonly isLocal: boolean;
  readonly host: string;
  /** Another Mac, whose screen this one can open (Screen Sharing); not a Linux server's. */
  readonly screenSharing: boolean;
} {
  const t = useT();
  const isLocal = useClient(client, () => client.isLocal);
  const name = useClient(client, () => client.hostInfo?.name);
  const screenSharing = useClient(client, () => !client.isLocal && client.hostInfo?.platform === "darwin");
  return { isLocal, host: friendlyDeviceName(name ?? "") || t("nav.otherComputer"), screenSharing };
}
