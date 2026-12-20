// Settings -> Browser & Computer: host-managed persistent Chrome and CuaDriver desktop control,
// keeping healthy defaults quiet (zero badge clutter) and progressively disclosing controls when enabled.

import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { StatusText } from "@/components/StatusText";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { Switch } from "@/components/ui/Switch";
import { toast } from "@/components/ui/Toaster";
import { ToggleGroup } from "@/components/ui/ToggleGroup";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowRotateClockwise, IconCircleInfo, IconGlobe2, IconMacbook, IconSquareArrowTopRight, IconStopCircle } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { type AutomationControlSettings, type GookoClient, type McpRoleScope, useClient } from "../client.ts";
import { CopyButton } from "../components/CopyButton.tsx";
import { shortHome } from "../format.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { automationQuery, errorText, useAutomationAction, useQueryErrorNotice } from "./settings/queries.ts";
import { SettingsFold } from "./settings/SettingsFold.tsx";
import { SettingsPageHeader, SettingsSectionHeader } from "./settings/SettingsHeader.tsx";
import { CardSkeleton } from "./settings/SettingsSkeletons.tsx";
import { settingsStyles } from "./settings/settings.styles.ts";
import { useHasOtherPeople } from "./settings/useHasOtherPeople.ts";

/** The official installer (cua.ai's CuaDriver quickstart); the app asks for its permissions itself. */
const INSTALL_CMD = '/bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)"';
const ROLES = ["main", "session", "run"] as const;

export function AutomationSettingsView({ client }: { client: GookoClient }) {
  const t = useT();
  const statusQuery = useQuery(automationQuery(client));
  const status = statusQuery.data;
  const loading = statusQuery.isPending && statusQuery.isFetching;
  const refreshing = statusQuery.isFetching && Boolean(status);
  const loadError = statusQuery.isError ? errorText(statusQuery.error) : "";
  const save = useAutomationAction<Partial<Record<"browserControl" | "computerControl", AutomationControlSettings>>>(client, "save_automation_settings");
  const openBrowser = useAutomationAction(client, "browser_open_login");
  const closeBrowser = useAutomationAction(client, "browser_stop");
  const saving = save.isPending;
  const browserBusy = openBrowser.isPending ? "open" : closeBrowser.isPending ? "stop" : null;

  const isLocal = useClient(client, () => client.isLocal);
  const serverHost = useClient(client, () => client.serverHost);
  const hostInfo = useClient(client, () => client.hostInfo);
  // The switches are the shared setup: the owner's to change, everyone's to see. A person's own browser is theirs.
  const owner = useClient(client, () => client.selfInfo?.user.role !== "member");
  const hasOthers = useHasOtherPeople(client);

  // A failed load says so in the app's error banner (the page keeps the last status it had).
  const showLoadError = useCallback((message: string) => client.showError(message), [client]);
  useQueryErrorNotice(statusQuery, showLoadError);

  const load = () => void statusQuery.refetch();
  const showError = (err: unknown) => client.showError(errorText(err));

  const updateControl = (target: "browserControl" | "computerControl", next: AutomationControlSettings) =>
    save.mutate({ [target]: next }, { onError: showError });

  const hostName = status?.host?.name || hostInfo?.name || serverHost || "Mac";

  const openLoginBrowser = () =>
    openBrowser.mutate(
      {},
      {
        onError: showError,
        // Here the window shows up by itself; on another Mac, say where it opened.
        onSuccess: (res) => {
          if (!isLocal) {
            toast.success(t("automation.browserOpenedRemote", { host: res.host?.name || hostName }), {
              duration: 8000,
              action: {
                label: t("automation.screenSharing"),
                onClick: () => void client.openScreenSharing(),
              },
            });
          }
        },
      },
    );

  const stopBrowser = () => closeBrowser.mutate({}, { onError: showError });

  const renderScopeRow = (target: "browserControl" | "computerControl", current: AutomationControlSettings, divided: boolean) => (
    <div {...stylex.props(settingsStyles.row, divided && settingsStyles.rowDivider)}>
      <span {...stylex.props(settingsStyles.label)}>
        <b {...stylex.props(settingsStyles.labelTitle)}>{target === "browserControl" ? t("automation.browserTitle") : t("automation.computerTitle")}</b>
        <small {...stylex.props(settingsStyles.labelDesc)}>{t("mcp.scopeLabel")}</small>
      </span>
      <span {...stylex.props(settingsStyles.control)}>
        <ToggleGroup<keyof McpRoleScope>
          size="sm"
          aria-label={t("mcp.scopeLabel")}
          disabled={saving || !owner}
          value={ROLES.filter((role) => current.scopes[role])}
          onChange={(next) => {
            const set = new Set(next);
            updateControl(target, {
              ...current,
              scopes: { main: set.has("main"), session: set.has("session"), run: set.has("run") },
            });
          }}
          items={[
            { value: "main", label: t("mcp.scopeMain") },
            { value: "session", label: t("mcp.scopeSession") },
            { value: "run", label: t("mcp.scopeRun") },
          ]}
        />
      </span>
    </div>
  );

  const browser = status?.browser;
  const computer = status?.computer;
  const cuaPermsReady = Boolean(computer?.installed && computer.accessibility === true && computer.screenRecording === true);
  const cuaNeedsPermission = Boolean(computer?.installed && (computer.accessibility === false || computer.screenRecording === false));
  const showPermsRow = Boolean(computer?.installed && computer.settings.enabled && !cuaPermsReady);

  const openLoginBtn = browser && (
    <Button
      size="sm"
      variant="secondary"
      icon={<Icon icon={IconSquareArrowTopRight} size={14} />}
      loading={browserBusy === "open"}
      disabled={!browser.available || browserBusy !== null}
      onClick={() => openLoginBrowser()}
    >
      {isLocal ? t("automation.openLoginLocal") : t("automation.openLoginRemote")}
    </Button>
  );

  const browserScoped = Boolean(browser?.settings.enabled);
  const computerScoped = Boolean(computer?.installed && computer.settings.enabled);

  const computerPermText = !computer?.installed ? undefined : cuaPermsReady ? t("automation.permsReadySummary") : t("automation.permsPendingSummary");
  const computerToggleSubtitle = computerPermText && computer?.version ? `${computerPermText} (CuaDriver v${computer.version})` : computerPermText;

  return (
    <>
      <SettingsPageHeader
        title={t("settings.automation")}
        description={!owner ? t("settings.ownerManaged") : undefined}
        action={
          <Tooltip content={t("automation.refresh")} side="bottom">
            <IconButton
              icon={<Icon icon={IconArrowRotateClockwise} size={15} className={stylex.props(refreshing && settingsStyles.spinIcon).className} />}
              label={t("automation.refresh")}
              title=""
              disabled={refreshing}
              onClick={load}
            />
          </Tooltip>
        }
      />

      {!loading && !status && loadError ? (
        <section {...stylex.props(settingsStyles.card)}>
          <div {...stylex.props(settingsStyles.row)}>
            <span {...stylex.props(settingsStyles.label)}>
              <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.loadFailed")}</b>
              <small {...stylex.props(settingsStyles.labelDesc, settingsStyles.errorText)}>{loadError}</small>
            </span>
            <Button size="sm" variant="secondary" onClick={load}>
              {t("settings.retry")}
            </Button>
          </div>
        </section>
      ) : (
        <>
          <SettingsSectionHeader
            title={t("automation.browserTitle")}
            description={t(hasOthers ? "automation.browserDesc" : "automation.browserDescSolo")}
            first
          />
          {loading && !status ? (
            <CardSkeleton rows={1} variant="list" label={t("chat.loading")} />
          ) : (
            browser && (
              <section {...stylex.props(settingsStyles.card)} aria-label={t("automation.browserTitle")}>
                <div {...stylex.props(settingsStyles.row)}>
                  <span {...stylex.props(settingsStyles.rowMain)}>
                    <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
                      <Icon icon={IconGlobe2} size={15} />
                    </span>
                    <span {...stylex.props(settingsStyles.label)}>
                      <b {...stylex.props(settingsStyles.labelTitle)}>
                        <span>{t("automation.browserToggle")}</span>
                        {!browser.available && <Badge tone="danger">{t("automation.chromeMissing")}</Badge>}
                        {browser.lease ? (
                          <StatusText tone="ok">{t("automation.leasedBy", { who: browser.lease.holderTitle ?? browser.lease.holder })}</StatusText>
                        ) : (
                          browser.available &&
                          browser.running && <StatusText tone="ok">{t("automation.browserRunning", { count: browser.tabCount })}</StatusText>
                        )}
                      </b>
                      <small {...stylex.props(settingsStyles.labelDesc)}>{t("automation.browserToggleHint")}</small>
                    </span>
                  </span>
                  <span {...stylex.props(settingsStyles.control)}>
                    <Switch
                      checked={browser.settings.enabled}
                      disabled={saving || !owner}
                      onCheckedChange={(next) => updateControl("browserControl", { ...browser.settings, enabled: next })}
                      aria-label={t("automation.browserToggle")}
                    />
                  </span>
                </div>

                {(browser.settings.enabled || browser.running) && (
                  <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
                    <span {...stylex.props(settingsStyles.label)} title={shortHome(browser.profileDir)}>
                      <b {...stylex.props(settingsStyles.labelTitle)}>{t("automation.browserLoginRow")}</b>
                      <small {...stylex.props(settingsStyles.labelDesc)}>{t("automation.browserLoginHint")}</small>
                    </span>
                    <span {...stylex.props(settingsStyles.control)}>
                      {browser.running && (
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<Icon icon={IconStopCircle} size={14} />}
                          loading={browserBusy === "stop"}
                          disabled={browserBusy !== null}
                          onClick={() => stopBrowser()}
                        >
                          {t("automation.stopBrowser")}
                        </Button>
                      )}
                      {isLocal ? (
                        openLoginBtn
                      ) : (
                        <Tooltip content={t("automation.openLoginRemoteTip", { host: hostName })} side="top">
                          <span>{openLoginBtn}</span>
                        </Tooltip>
                      )}
                    </span>
                  </div>
                )}
              </section>
            )
          )}

          <SettingsSectionHeader title={t("automation.computerTitle")} description={t("automation.computerDesc")} />
          {loading && !status ? (
            <CardSkeleton rows={1} variant="list" label={t("chat.loading")} />
          ) : (
            computer && (
              <>
                <section {...stylex.props(settingsStyles.card)} aria-label={t("automation.computerTitle")}>
                  <div {...stylex.props(settingsStyles.row)}>
                    <span {...stylex.props(settingsStyles.rowMain)}>
                      <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
                        <Icon icon={IconMacbook} size={15} />
                      </span>
                      <span {...stylex.props(settingsStyles.label)}>
                        <b {...stylex.props(settingsStyles.labelTitle)}>
                          <span>{t("automation.computerToggle")}</span>
                          {!computer.installed ? (
                            <Badge tone="warning">{t("automation.notInstalled")}</Badge>
                          ) : cuaNeedsPermission ? (
                            <Badge tone="warning">{t("automation.needsPermission")}</Badge>
                          ) : computer.lease ? (
                            <StatusText tone="ok">{t("automation.leasedBy", { who: computer.lease.holderTitle ?? computer.lease.holder })}</StatusText>
                          ) : computer.updateAvailable && computer.latestVersion ? (
                            <StatusText dot={false}>{`↑ v${computer.latestVersion}`}</StatusText>
                          ) : null}
                        </b>
                        {computerToggleSubtitle && <small {...stylex.props(settingsStyles.labelDesc)}>{computerToggleSubtitle}</small>}
                      </span>
                    </span>
                    <span {...stylex.props(settingsStyles.control)}>
                      <Switch
                        checked={computer.settings.enabled}
                        disabled={saving || !owner}
                        onCheckedChange={(next) => updateControl("computerControl", { ...computer.settings, enabled: next })}
                        aria-label={t("automation.computerToggle")}
                      />
                    </span>
                  </div>

                  {!computer.installed && (
                    <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
                      <span {...stylex.props(settingsStyles.label)}>
                        <b {...stylex.props(settingsStyles.labelTitle)}>
                          {isLocal ? t("automation.installTitle") : t("automation.installTitleRemote", { host: hostName })}
                        </b>
                        <small {...stylex.props(settingsStyles.labelDesc, sharedStyles.mono)}>{INSTALL_CMD}</small>
                        <small {...stylex.props(settingsStyles.labelDesc)}>{t("automation.installHint")}</small>
                      </span>
                      <span {...stylex.props(settingsStyles.control)}>
                        <CopyButton value={INSTALL_CMD} label={t("automation.copyInstall")} />
                      </span>
                    </div>
                  )}

                  {showPermsRow && (
                    <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
                      <span {...stylex.props(settingsStyles.label)}>
                        <b {...stylex.props(settingsStyles.labelTitle)}>{t("automation.permsTitle")}</b>
                        <small {...stylex.props(settingsStyles.labelDesc)}>
                          {isLocal ? t("automation.permsHintLocal") : t("automation.permsHintRemote", { host: hostName })}
                        </small>
                      </span>
                      <span {...stylex.props(settingsStyles.control, settingsStyles.controlWrap)}>
                        {computer.accessibility !== true &&
                          (isLocal && owner ? (
                            <Button
                              size="sm"
                              variant="secondary"
                              icon={<Icon icon={IconSquareArrowTopRight} size={14} />}
                              onClick={() => void client.openSystemSettings("accessibility")}
                            >
                              {t("automation.openPermAccessibility")}
                            </Button>
                          ) : (
                            <StatusText tone={computer.accessibility === false ? "warn" : "muted"}>
                              {t("automation.permAccessibility")} ·{" "}
                              {computer.accessibility === false ? t("automation.permMissing") : t("automation.permUnknown")}
                            </StatusText>
                          ))}
                        {computer.screenRecording !== true &&
                          (isLocal && owner ? (
                            <Button
                              size="sm"
                              variant="secondary"
                              icon={<Icon icon={IconSquareArrowTopRight} size={14} />}
                              onClick={() => void client.openSystemSettings("screenRecording")}
                            >
                              {t("automation.openPermScreen")}
                            </Button>
                          ) : (
                            <StatusText tone={computer.screenRecording === false ? "warn" : "muted"}>
                              {t("automation.permScreen")} · {computer.screenRecording === false ? t("automation.permMissing") : t("automation.permUnknown")}
                            </StatusText>
                          ))}
                        {!isLocal && (
                          <Button
                            size="sm"
                            variant="secondary"
                            icon={<Icon icon={IconSquareArrowTopRight} size={14} />}
                            onClick={() => void client.openScreenSharing()}
                          >
                            {t("automation.screenSharing")}
                          </Button>
                        )}
                      </span>
                    </div>
                  )}

                  {computer.installed &&
                    computer.settings.enabled &&
                    !computer.error &&
                    computer.healthHints &&
                    computer.healthHints.length > 0 &&
                    computer.healthOverall !== "ok" && (
                      <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
                        <span {...stylex.props(settingsStyles.label)}>
                          <small {...stylex.props(settingsStyles.labelDesc)}>{computer.healthHints.join("; ")}</small>
                        </span>
                      </div>
                    )}

                  {computer.error && (
                    <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
                      <span {...stylex.props(settingsStyles.label)}>
                        <small {...stylex.props(settingsStyles.labelDesc, settingsStyles.errorText)}>{computer.error}</small>
                      </span>
                    </div>
                  )}
                </section>

                <p {...stylex.props(settingsStyles.noteBox)}>
                  <Icon icon={IconCircleInfo} size={14} className={stylex.props(settingsStyles.noteBoxIcon).className} />
                  <span>{t(hasOthers ? "automation.guardrailsSummary" : "automation.guardrailsSummarySolo")}</span>
                </p>
              </>
            )
          )}

          {/* Which conversations may use them: the defaults suit most people. */}
          {(browserScoped || computerScoped) && (
            <SettingsFold title={t("settings.advanced")}>
              <section {...stylex.props(settingsStyles.card)} aria-label={t("settings.advanced")}>
                {browser && browserScoped && renderScopeRow("browserControl", browser.settings, false)}
                {computer && computerScoped && renderScopeRow("computerControl", computer.settings, browserScoped)}
              </section>
            </SettingsFold>
          )}
        </>
      )}
    </>
  );
}
