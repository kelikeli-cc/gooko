// Settings → Browser & computer: the steps on the host that are left before Gooko can use them, ticked as they get done
// (the page asks again by itself). Here on the host Terminal is opened with the installer; on another computer the
// command is copied there, through Screen Sharing.

import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { toast } from "@/components/ui/Toaster";
import { useCopyFeedback } from "@/components/ui/useCopyFeedback";
import { IconCheckCircle2, IconSquareArrowTopRight } from "@/icons/central";
import { colors } from "@/theme/tokens.stylex";
import { CUA_DRIVER_INSTALL } from "../../../../../src/shared/cua-driver.ts";
import { type AutomationStatusResponse, type GookoClient, useClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import type { ControlStep, ControlStepId } from "./controlSetup.ts";
import { SettingsSectionHeader } from "./SettingsHeader.tsx";
import { settingsStyles } from "./settings.styles.ts";

const CHROME_URL = "https://www.google.com/chrome/";

const styles = stylex.create({
  mark: { display: "grid", placeItems: "center", flexShrink: 0, width: 18, height: 18, color: colors.ok },
  todo: { width: 15, height: 15, borderRadius: "50%", borderWidth: 1, borderStyle: "solid", borderColor: colors.faint },
  now: { borderColor: colors.strong },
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
  const [inTerminal, setInTerminal] = useState(false);
  const { copied, copy } = useCopyFeedback();
  const now = steps.find((step) => !step.done)?.id;

  const install = async () => {
    if (await client.installComputerControl()) setInTerminal(true);
    else toast.error(t("automation.setup.installFailed"));
  };
  const copyButton = (
    <Button size="sm" variant={isLocal ? "ghost" : "primary"} onClick={() => void copy(CUA_DRIVER_INSTALL)}>
      {copied ? t("session.copied") : t("automation.setup.copyCommand")}
    </Button>
  );
  const screenSharing = !isLocal && (
    <Button size="sm" variant="secondary" icon={<Icon icon={IconSquareArrowTopRight} size={14} />} onClick={() => void client.openScreenSharing()}>
      {t("automation.screenSharing")}
    </Button>
  );
  const pane = (id: "accessibility" | "screenRecording", label: string) =>
    computer[id] !== true && (
      <Button size="sm" variant="secondary" icon={<Icon icon={IconSquareArrowTopRight} size={14} />} onClick={() => void client.openSystemSettings(id)}>
        {label}
      </Button>
    );

  const rows: Record<ControlStepId, { title: string; text: string; action?: ReactNode }> = {
    driver: {
      title: t("automation.setup.driver"),
      text: !isLocal ? t("automation.setup.driverRemote", { host: hostName }) : t(inTerminal ? "automation.setup.driverWaiting" : "automation.setup.driverWhy"),
      action: isLocal ? (
        <>
          {copyButton}
          <Button size="sm" variant={inTerminal ? "secondary" : "primary"} onClick={() => void install()}>
            {t(inTerminal ? "automation.setup.installAgain" : "automation.setup.install")}
          </Button>
        </>
      ) : (
        <>
          {screenSharing}
          {copyButton}
        </>
      ),
    },
    permissions: {
      title: t("automation.setup.permissions"),
      text: isLocal ? t("automation.setup.permissionsWhy") : t("automation.setup.permissionsRemote", { host: hostName }),
      action: isLocal ? (
        <>
          {pane("accessibility", t("automation.permAccessibility"))}
          {pane("screenRecording", t("automation.permScreen"))}
        </>
      ) : (
        screenSharing
      ),
    },
    chrome: {
      title: t("automation.setup.chrome"),
      text: isLocal ? t("automation.setup.chromeWhy") : t("automation.setup.chromeRemote", { host: hostName }),
      action: isLocal && (
        <Button
          size="sm"
          variant="secondary"
          icon={<Icon icon={IconSquareArrowTopRight} size={14} />}
          onClick={() => window.open(CHROME_URL, "_blank", "noopener,noreferrer")}
        >
          {t("automation.setup.chromeGet")}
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
              <span {...stylex.props(settingsStyles.rowMain)}>
                <span {...stylex.props(styles.mark)} role="img" aria-label={t(done ? "automation.setup.done" : "automation.setup.todo")}>
                  {done ? (
                    <Icon icon={IconCheckCircle2} size={16} />
                  ) : id === "driver" && inTerminal ? (
                    <Spinner size={14} />
                  ) : (
                    <span {...stylex.props(styles.todo, id === now && styles.now)} />
                  )}
                </span>
                <span {...stylex.props(settingsStyles.label)}>
                  <b {...stylex.props(settingsStyles.labelTitle)}>{title}</b>
                  {!done && <small {...stylex.props(settingsStyles.labelDesc)}>{text}</small>}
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
