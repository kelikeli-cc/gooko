// Settings → Integrations: Reminders, Calendar and Shortcuts of the Mac Gooko runs on. Off until the owner turns one on, which has
// macOS ask there; while macOS has not said yes, the row says what is missing and the page asks again by itself.

import * as stylex from "@stylexjs/stylex";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ScopeToggle, scopeText } from "@/components/ScopeToggle";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { Switch } from "@/components/ui/Switch";
import { IconCalendar1, IconCheckCircle2, IconCrossMedium, IconLayersTwo, IconSquareArrowTopRight } from "@/icons/central";
import { colors } from "@/theme/tokens.stylex";
import type { AutomationControlSettings, MacAppId, MacAppStatus, MacAppsStatus } from "../../../../../src/protocol.ts";
import type { MacAppsChange } from "../../../../../src/shared/rpc-results.ts";
import type { GookoClient } from "../../client.ts";
import { friendlyDeviceName } from "../../deviceName.ts";
import { useHostPlace } from "../../hostPlace.ts";
import { useT } from "../../i18n.ts";
import { Icon, type IconComponent } from "../../icon.tsx";
import { DrawerRow, DrawerSetting } from "./DrawerRow.tsx";
import { errorText, settingsKeys } from "./queries.ts";
import { SettingsSectionHeader } from "./SettingsHeader.tsx";
import { CardSkeleton } from "./SettingsSkeletons.tsx";
import { settingsStyles } from "./settings.styles.ts";
import { macAppsAskAgainMs } from "./settingsRules.ts";

export const MAC_APPS: readonly MacAppId[] = ["reminders", "calendar", "shortcuts"];
/** Where this is not a Mac, or it gives no icon. */
const ICONS = { reminders: IconCheckCircle2, calendar: IconCalendar1, shortcuts: IconLayersTwo } as const;

const styles = stylex.create({
  // An app's icon has its own shape and a margin around it: it reaches past the 28 px of a logo to look as large.
  // The shadow is the edge of a white one on the white card.
  appIcon: { display: "block", flexShrink: 0, width: 34, height: 34, margin: -3, filter: `drop-shadow(0 0 0.5px ${colors.lineStrong})` },
  trusted: { display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 6 },
});

function AppRow({
  icon,
  image,
  name,
  hint,
  divided,
  meta,
  controls,
  children,
}: {
  icon: IconComponent;
  image?: string;
  name: string;
  hint: string;
  divided?: boolean;
  meta?: string;
  controls?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <DrawerRow
      divided={divided}
      icon={
        image ? (
          <img {...stylex.props(styles.appIcon)} src={image} alt="" />
        ) : (
          <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
            <Icon icon={icon} />
          </span>
        )
      }
      label={
        <span {...stylex.props(settingsStyles.label)}>
          <b {...stylex.props(settingsStyles.labelTitle)}>{name}</b>
          <small {...stylex.props(settingsStyles.labelDesc)} aria-live="polite">
            {hint}
          </small>
        </span>
      }
      meta={meta}
      controls={controls}
    >
      {children}
    </DrawerRow>
  );
}

/** `only`: the ones a search of the page leaves. */
export function MacAppsSection({ client, only = MAC_APPS }: { client: GookoClient; only?: readonly MacAppId[] }) {
  const t = useT();
  const queryClient = useQueryClient();
  const place = useHostPlace(client);
  const { data: status, isPending } = useQuery({
    queryKey: settingsKeys.macApps,
    queryFn: () => client.request("macApps.get"),
    // Answered on the Mac, in its prompt or its System Settings: seen here without a refresh.
    refetchInterval: ({ state: { data } }) => (data ? macAppsAskAgainMs(data) : false),
  });
  const { data: icons } = useQuery({ queryKey: settingsKeys.macAppIcons, queryFn: () => client.macAppIcons(), staleTime: Number.POSITIVE_INFINITY });
  const change = useMutation({
    mutationFn: (ask: () => Promise<MacAppsStatus>) => ask(),
    onSuccess: async (next) => {
      await queryClient.cancelQueries({ queryKey: settingsKeys.macApps });
      queryClient.setQueryData(settingsKeys.macApps, next);
    },
    onError: (error) => client.showError(errorText(error)),
  });
  if (only.length === 0) return null;
  if (isPending) {
    return (
      <>
        <SettingsSectionHeader title={t("macApps.title")} first />
        <CardSkeleton rows={3} variant="list" label={t("chat.loading")} />
      </>
    );
  }
  // A server from before it.
  if (!status) return null;

  const { isLocal } = place;
  const host = friendlyDeviceName(status.host) || place.host;
  const header = (
    <SettingsSectionHeader first title={t("macApps.title")} description={isLocal || status.unavailable ? undefined : t("macApps.desc", { host })} />
  );

  if (status.unavailable) {
    return (
      <section aria-label={t("macApps.title")}>
        {header}
        <div {...stylex.props(settingsStyles.card)}>
          <AppRow
            icon={IconCalendar1}
            name={t("macApps.both")}
            hint={status.unavailable === "mac" ? t("macApps.needsMac", { host }) : isLocal ? t("macApps.needsApp") : t("macApps.needsAppRemote", { host })}
          />
        </div>
      </section>
    );
  }

  const save = (id: MacAppId, settings: Partial<AutomationControlSettings>) => {
    const params: MacAppsChange = { [id]: settings };
    change.mutate(() => client.request("macApps.update", params));
  };

  /** What the row says while it is on: what is missing, and the way to it. */
  const missing = (id: MacAppId, { access, asking }: MacAppStatus): { text: string; action?: ReactNode } | undefined => {
    const reach = (label: string, open: () => Promise<boolean>) => (
      <Button size="sm" variant="secondary" icon={<Icon icon={IconSquareArrowTopRight} />} onClick={() => void open()}>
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
          <Button size="sm" variant="secondary" disabled={change.isPending} onClick={() => change.mutate(() => client.request("macApps.grant", { app: id }))}>
            {t("macApps.allow")}
          </Button>
        ),
      };
    }
    if (access === "denied") {
      return isLocal
        ? { text: t("macApps.denied"), action: reach(t("macApps.openSettings"), () => client.openSystemSettings(id)) }
        : { text: t("macApps.deniedRemote", { host, app: t(id === "shortcuts" ? "macApps.automation" : `macApps.${id}`) }), action: screenSharing };
    }
    return { text: access === "restricted" ? t("macApps.restricted") : t("macApps.unknown") };
  };

  return (
    <section aria-label={t("macApps.title")}>
      {header}
      <div {...stylex.props(settingsStyles.card)}>
        {only.map((id, index) => {
          const app = status.apps[id];
          const { enabled, scopes } = app.settings;
          const name = t(`macApps.${id}`);
          const gap = enabled ? missing(id, app) : undefined;
          return (
            <AppRow
              key={id}
              icon={ICONS[id]}
              image={icons?.[id]}
              name={name}
              hint={gap?.text ?? t(`macApps.${id}Hint`)}
              divided={index > 0}
              meta={scopeText(t, scopes)}
              controls={
                <>
                  {gap?.action}
                  <Switch checked={enabled} disabled={change.isPending} onCheckedChange={(next) => save(id, { enabled: next })} aria-label={name} />
                </>
              }
            >
              {enabled && !gap && (
                <>
                  <DrawerSetting label={t("mcp.scopeLabel")}>
                    <ScopeToggle
                      label={t("macApps.scopeOf", { app: name })}
                      disabled={change.isPending}
                      scopes={scopes}
                      onChange={(next) => save(id, { scopes: next })}
                    />
                  </DrawerSetting>
                  {id === "shortcuts" && status.trustedShortcuts.length > 0 && (
                    <DrawerSetting label={t("macApps.trusted")}>
                      <span {...stylex.props(styles.trusted)}>
                        {status.trustedShortcuts.map((shortcut) => (
                          <Button
                            key={shortcut.id}
                            size="sm"
                            variant="secondary"
                            disabled={change.isPending}
                            aria-label={t("macApps.distrust", { name: shortcut.name })}
                            title={t("macApps.distrust", { name: shortcut.name })}
                            iconRight={<Icon icon={IconCrossMedium} size={12} />}
                            onClick={() => change.mutate(() => client.request("macApps.shortcuts.distrust", { id: shortcut.id }))}
                          >
                            {shortcut.name}
                          </Button>
                        ))}
                      </span>
                    </DrawerSetting>
                  )}
                </>
              )}
            </AppRow>
          );
        })}
      </div>
    </section>
  );
}
