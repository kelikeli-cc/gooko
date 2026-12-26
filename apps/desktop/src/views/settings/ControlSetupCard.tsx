// Settings → Browser & computer: what is left before Gooko can use them, ticked as it gets done (the page asks again by
// itself). The server installs the driver itself and has macOS ask for the permissions; one that does not
// (src/main.ts: a home of its own beside the live one) gets the command to copy.

import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { useCopyFeedback } from "@/components/ui/useCopyFeedback";
import { IconCheckCircle2, IconSquareArrowTopRight } from "@/icons/central";
import { colors } from "@/theme/tokens.stylex";
import { CUA_DRIVER_INSTALL } from "../../../../../src/shared/cua-driver.ts";
import { type AutomationStatusResponse, type GookoClient, useClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import type { ControlStep, ControlStepId } from "./controlSetup.ts";
import { errorText, useAutomationAction } from "./queries.ts";
import { SettingsSectionHeader } from "./SettingsHeader.tsx";
import { settingsStyles } from "./settings.styles.ts";

const CHROME_URL = "https://www.google.com/chrome/";

const styles = stylex.create({
  mark: { display: "grid", placeItems: "center", flexShrink: 0, width: 18, height: 18, color: colors.ok },
  todo: { width: 15, height: 15, borderRadius: "50%", borderWidth: 1, borderStyle: "solid", borderColor: colors.faint },
  now: { borderColor: colors.strong },
  // Beside the title where the text under it is a list.
  top: { alignItems: "flex-start" },
  steps: { display: "grid", gap: 4, marginBlock: 4, marginInline: 0, paddingInlineStart: 16 },
  way: { display: "block" },
});

export function ControlSetupCard({
  client,
  steps,
  computer,
  hostName,
}: {
  client: GookoClient;
  steps: readonly ControlStep[];
  computer: AutomationStatusResponse["computer"];
  hostName: string;
}) {
  const t = useT();
  const isLocal = useClient(client, () => client.isLocal);
  const install = useAutomationAction(client, "computer_install");
  const grant = useAutomationAction(client, "computer_grant");
  // macOS shows its Screen Recording prompt only once ever: from the first click on, the way to its settings stays.
  const [asked, setAsked] = useState(false);
  const { copied, copy } = useCopyFeedback();
  const now = steps.find((step) => !step.done)?.id;

  const onError = (error: unknown) => client.showError(errorText(error));
  const { setup } = computer;
  const state = setup?.install;
  const failed = state?.phase === "failed" ? state.reason : undefined;
  const installing = install.isPending || (state !== undefined && !failed);
  const granting = grant.isPending || setup?.granting === true;
  // A server that does not ask, or a driver that cannot be asked for: only the switches in System Settings are left.
  const manual = !setup || setup.manual === true;

  const copyButton = (
    <Button size="sm" variant={setup ? "ghost" : "primary"} onClick={() => void copy(CUA_DRIVER_INSTALL)}>
      {copied ? t("session.copied") : t("automation.setup.copyCommand")}
    </Button>
  );
  const screenSharing = !isLocal && (
    <Button size="sm" variant="secondary" icon={<Icon icon={IconSquareArrowTopRight} />} onClick={() => void client.openScreenSharing()}>
      {t("automation.screenSharing")}
    </Button>
  );
  const pane = (id: "accessibility" | "screenRecording", label: string) =>
    computer[id] !== true && (
      <Button size="sm" variant="secondary" icon={<Icon icon={IconSquareArrowTopRight} />} onClick={() => void client.openSystemSettings(id)}>
        {label}
      </Button>
    );

  const driverText = (): string => {
    if (!setup) return isLocal ? t("automation.setup.driverCopy") : t("automation.setup.driverRemote", { host: hostName });
    if (failed && !isLocal) {
      if (failed === "download") return t("automation.setup.failedDownloadRemote", { host: hostName });
      if (failed === "permission") return t("automation.setup.failedPermissionRemote", { host: hostName });
      return t("automation.setup.failedOtherRemote", { host: hostName });
    }
    if (failed === "download") return t("automation.setup.failedDownload");
    if (failed === "permission") return t("automation.setup.failedPermission");
    if (failed) return t("automation.setup.failedOther");
    if (state?.phase === "downloading") return t("automation.setup.downloading", { percent: state.percent });
    if (state?.phase === "installing") return t("automation.setup.installing");
    return isLocal ? t("automation.setup.driverWhy") : t("automation.setup.driverWhyRemote", { host: hostName });
  };
  // macOS asks for nothing there: the way in is shown before anything was clicked, and gone once Accessibility is on.
  const byHand = computer.installed && setup?.addByHand === true && computer.accessibility !== true;
  const permissionsText = (): string => {
    const host = { host: hostName };
    if (byHand) return isLocal ? t("automation.setup.overrideWhy") : t("automation.setup.overrideWhyRemote", host);
    if (computer.installed && computer.accessibility === true && !manual)
      return isLocal ? t("automation.setup.screenLeft") : t("automation.setup.screenLeftRemote", host);
    if (computer.installed && manual) return isLocal ? t("automation.setup.permissionsManual") : t("automation.setup.permissionsManualRemote", host);
    if (computer.installed && (granting || asked)) return isLocal ? t("automation.setup.permissionsAsked") : t("automation.setup.permissionsAskedRemote", host);
    return isLocal ? t("automation.setup.permissionsWhy") : t("automation.setup.permissionsRemote", host);
  };
  const rows: Record<ControlStepId, { title: string; text: string; action?: ReactNode }> = {
    driver: {
      title: t("automation.setup.driver"),
      text: driverText(),
      action: !setup ? (
        <>
          {screenSharing}
          {copyButton}
        </>
      ) : (
        !installing && (
          <>
            {failed === "other" && screenSharing}
            {failed === "other" && copyButton}
            <Button size="sm" variant="primary" onClick={() => install.mutate({}, { onError })}>
              {failed ? t("settings.retry") : t("automation.setup.install")}
            </Button>
          </>
        )
      ),
    },
    permissions: {
      title: t("automation.setup.permissions"),
      text: permissionsText(),
      action: (
        <>
          {!isLocal && screenSharing}
          {isLocal && (granting || asked || manual) && (
            <>
              {pane("accessibility", t(byHand ? "macApps.openSettings" : "automation.permAccessibility"))}
              {!byHand && pane("screenRecording", t("automation.permScreen"))}
            </>
          )}
          {!manual && !granting && !(byHand && asked) && (
            <Button
              size="sm"
              variant="primary"
              onClick={() =>
                grant.mutate(
                  {},
                  {
                    onError,
                    onSuccess: () => {
                      setAsked(true);
                      if (byHand && isLocal) void client.openSystemSettings("accessibility");
                    },
                  },
                )
              }
            >
              {t("automation.setup.permissionsAsk")}
            </Button>
          )}
        </>
      ),
    },
    browser: {
      title: t("automation.setup.browser"),
      text: isLocal ? t("automation.setup.browserWhy") : t("automation.setup.browserRemote", { host: hostName }),
      action: isLocal && (
        <Button
          size="sm"
          variant="secondary"
          icon={<Icon icon={IconSquareArrowTopRight} />}
          onClick={() => window.open(CHROME_URL, "_blank", "noopener,noreferrer")}
        >
          {t("automation.setup.browserGet")}
        </Button>
      ),
    },
  };

  return (
    <>
      <SettingsSectionHeader
        title={t("automation.setup.title")}
        description={isLocal ? t("automation.setup.desc") : t("automation.setup.descRemote", { host: hostName })}
        first
      />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("automation.setup.title")}>
        {steps.map(({ id, done }, index) => {
          const { title, text, action } = rows[id];
          // The permissions are the driver's: nothing to switch on before it is there.
          const open = !done && (id !== "permissions" || computer.installed);
          return (
            <div key={id} {...stylex.props(settingsStyles.row, index > 0 && settingsStyles.rowDivider)}>
              <span {...stylex.props(settingsStyles.rowMain, id === "permissions" && byHand && !done && styles.top)}>
                <span {...stylex.props(styles.mark)} role="img" aria-label={t(done ? "automation.setup.done" : "automation.setup.todo")}>
                  {done ? (
                    <Icon icon={IconCheckCircle2} />
                  ) : (id === "driver" && installing) || (id === "permissions" && granting) ? (
                    <Spinner size={14} />
                  ) : (
                    <span {...stylex.props(styles.todo, id === now && styles.now)} />
                  )}
                </span>
                <span {...stylex.props(settingsStyles.label)}>
                  <b {...stylex.props(settingsStyles.labelTitle)}>{title}</b>
                  {!done && <small {...stylex.props(settingsStyles.labelDesc)}>{text}</small>}
                  {id === "permissions" && byHand && (
                    <ol {...stylex.props(settingsStyles.labelDesc, styles.steps)}>
                      <li>{t("automation.setup.overrideAdd")}</li>
                      <li>
                        <span {...stylex.props(styles.way)}>{t("automation.setup.overrideAllow")}</span>
                        <span {...stylex.props(styles.way)}>{t("automation.setup.overrideSome")}</span>
                      </li>
                    </ol>
                  )}
                </span>
              </span>
              {open && action && <span {...stylex.props(settingsStyles.control, settingsStyles.controlWrap)}>{action}</span>}
            </div>
          );
        })}
      </section>
    </>
  );
}
