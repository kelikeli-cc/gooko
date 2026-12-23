// Settings → Integrations: Reminders and Calendar of the Mac Gooko runs on. Off until the owner turns one on, which has
// macOS ask there; while macOS has not said yes, the row says what is missing and the page asks again by itself.

import * as stylex from "@stylexjs/stylex";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { Switch } from "@/components/ui/Switch";
import { ToggleGroup } from "@/components/ui/ToggleGroup";
import { IconCalendar, IconCheckCircle2, IconSquareArrowTopRight } from "@/icons/central";
import type { AutomationControlSettings, MacAppId, MacAppStatus, MacAppsStatus, McpRoleScope } from "../../../../../src/protocol.ts";
import type { GookoClient } from "../../client.ts";
import { friendlyDeviceName } from "../../deviceName.ts";
import { useHostPlace } from "../../hostPlace.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { errorText, settingsKeys } from "./queries.ts";
import { SettingsSectionHeader } from "./SettingsHeader.tsx";
import { settingsStyles } from "./settings.styles.ts";

const APPS: readonly MacAppId[] = ["reminders", "calendar"];
const ROLES = ["main", "session", "run"] as const;
const ICONS = { reminders: IconCheckCircle2, calendar: IconCalendar } as const;

const styles = stylex.create({
  // Part of the app's own row: closer to it, and in line with its name.
  scopes: { minHeight: 0, paddingTop: 0, paddingLeft: 56 },
});

const waiting = (app: MacAppStatus) => app.settings.enabled && app.access !== "granted" && app.access !== "restricted";

export function MacAppsSection({ client }: { client: GookoClient }) {
  const t = useT();
  const queryClient = useQueryClient();
  const place = useHostPlace(client);
  const { data: status } = useQuery({
    queryKey: settingsKeys.macApps,
    queryFn: () => client.request<MacAppsStatus>("get_mac_apps"),
    // Answered on the Mac, in its prompt or its System Settings: seen here without a refresh.
    refetchInterval: ({ state: { data } }) => (data && !data.unavailable && APPS.some((id) => waiting(data.apps[id])) ? 2_000 : false),
  });
  const change = useMutation({
    mutationFn: ({ method, params }: { method: "save_mac_apps" | "grant_mac_app"; params: Record<string, unknown> }) =>
      client.request<MacAppsStatus>(method, params),
    onSuccess: async (next) => {
      await queryClient.cancelQueries({ queryKey: settingsKeys.macApps });
      queryClient.setQueryData(settingsKeys.macApps, next);
    },
    onError: (error) => client.showError(errorText(error)),
  });
  // Nothing while it loads, and nothing on a server from before it.
  if (!status) return null;

  const { isLocal } = place;
  const host = friendlyDeviceName(status.host) || place.host;
  const header = <SettingsSectionHeader title={t("macApps.title")} description={isLocal || status.unavailable ? undefined : t("macApps.desc", { host })} />;

  if (status.unavailable) {
    return (
      <section aria-label={t("macApps.title")}>
        {header}
        <div {...stylex.props(settingsStyles.card)}>
          <div {...stylex.props(settingsStyles.row)}>
            <span {...stylex.props(settingsStyles.rowMain)}>
              <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
                <Icon icon={IconCalendar} size={15} />
              </span>
              <span {...stylex.props(settingsStyles.label)}>
                <b {...stylex.props(settingsStyles.labelTitle)}>{t("macApps.both")}</b>
                <small {...stylex.props(settingsStyles.labelDesc)}>
                  {status.unavailable === "mac" ? t("macApps.needsMac", { host }) : isLocal ? t("macApps.needsApp") : t("macApps.needsAppRemote", { host })}
                </small>
              </span>
            </span>
          </div>
        </div>
      </section>
    );
  }

  const save = (id: MacAppId, settings: Partial<AutomationControlSettings>) => change.mutate({ method: "save_mac_apps", params: { [id]: settings } });

  /** What the row says while it is on: what is missing, and the way to it. */
  const missing = (id: MacAppId, { access, asking }: MacAppStatus): { text: string; action?: ReactNode } | undefined => {
    const reach = (label: string, open: () => Promise<boolean>) => (
      <Button size="sm" variant="secondary" icon={<Icon icon={IconSquareArrowTopRight} size={14} />} onClick={() => void open()}>
        {label}
      </Button>
    );
    const screenSharing = isLocal ? undefined : reach(t("automation.screenSharing"), () => client.openScreenSharing());
    if (access === "granted") return undefined;
    if (asking) return { text: isLocal ? t("macApps.asking") : t("macApps.askingRemote", { host }), action: screenSharing ?? <Spinner size={14} /> };
    if (access === "undecided") {
      return {
        text: t("macApps.undecided"),
        action: (
          <Button size="sm" variant="secondary" disabled={change.isPending} onClick={() => change.mutate({ method: "grant_mac_app", params: { app: id } })}>
            {t("macApps.allow")}
          </Button>
        ),
      };
    }
    if (access === "denied") {
      return isLocal
        ? { text: t("macApps.denied"), action: reach(t("macApps.openSettings"), () => client.openSystemSettings(id)) }
        : { text: t("macApps.deniedRemote", { host, app: t(`macApps.${id}`) }), action: screenSharing };
    }
    return { text: access === "restricted" ? t("macApps.restricted") : t("macApps.unknown") };
  };

  return (
    <section aria-label={t("macApps.title")}>
      {header}
      <div {...stylex.props(settingsStyles.card)}>
        {APPS.map((id, index) => {
          const app = status.apps[id];
          const { enabled, scopes } = app.settings;
          const name = t(`macApps.${id}`);
          const gap = enabled ? missing(id, app) : undefined;
          return (
            <Fragment key={id}>
              <div {...stylex.props(settingsStyles.row, index > 0 && settingsStyles.rowDivider)}>
                <span {...stylex.props(settingsStyles.rowMain)}>
                  <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
                    <Icon icon={ICONS[id]} size={15} />
                  </span>
                  <span {...stylex.props(settingsStyles.label)}>
                    <b {...stylex.props(settingsStyles.labelTitle)}>{name}</b>
                    <small {...stylex.props(settingsStyles.labelDesc)} aria-live="polite">
                      {gap?.text ?? t(`macApps.${id}Hint`)}
                    </small>
                  </span>
                </span>
                <span {...stylex.props(settingsStyles.control)}>
                  {gap?.action}
                  <Switch checked={enabled} disabled={change.isPending} onCheckedChange={(next) => save(id, { enabled: next })} aria-label={name} />
                </span>
              </div>
              {enabled && !gap && (
                <div {...stylex.props(settingsStyles.row, styles.scopes)}>
                  <span {...stylex.props(settingsStyles.labelDesc)}>{t("mcp.scopeLabel")}</span>
                  <span {...stylex.props(settingsStyles.control)}>
                    <ToggleGroup<keyof McpRoleScope>
                      size="sm"
                      aria-label={t("macApps.scopeOf", { app: name })}
                      disabled={change.isPending}
                      value={ROLES.filter((role) => scopes[role])}
                      onChange={(next) => save(id, { scopes: { main: next.includes("main"), session: next.includes("session"), run: next.includes("run") } })}
                      items={[
                        { value: "main", label: t("mcp.scopeMain") },
                        { value: "session", label: t("mcp.scopeSession") },
                        { value: "run", label: t("mcp.scopeRun") },
                      ]}
                    />
                  </span>
                </div>
              )}
            </Fragment>
          );
        })}
      </div>
    </section>
  );
}
