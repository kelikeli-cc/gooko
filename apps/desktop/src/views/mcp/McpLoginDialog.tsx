// 2-step OAuth sign-in modal with live status polling and remote loopback callback relay.

import * as stylex from "@stylexjs/stylex";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { TextField } from "@/components/ui/TextField";
import { IconCheckCircle2, IconSquareArrowTopRight } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { colors, radii } from "@/theme/tokens.stylex";
import { type GookoClient, useClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { settingsStyles } from "../settings/settings.styles.ts";
import { mcpStyles } from "./mcp.styles.ts";

export interface LoginSession {
  server: string;
  loginId: string;
  state: "starting" | "waiting" | "done" | "error";
  authUrl?: string;
  message: string;
  initiatorDeviceId?: string;
  isLocal?: boolean;
}

type LoginStatus = Pick<LoginSession, "state" | "authUrl" | "message">;
const isFinished = ({ state }: LoginStatus) => state === "done" || state === "error";

export function McpLoginDialog({
  client,
  initial,
  onClose,
  onSignedIn,
}: {
  client: GookoClient;
  initial: LoginSession;
  onClose: () => void;
  onSignedIn: () => void;
}) {
  const t = useT();
  const clientIsLocal = useClient(client, () => client.isLocal);
  const [redirectUrl, setRedirectUrl] = useState("");
  const queryClient = useQueryClient();
  const { loginId } = initial;
  const queryKey = ["mcp-login", loginId];
  // Asked every 2 s until it ends, also while the window is hidden: the person is in the browser then.
  const { data: status } = useQuery({
    queryKey,
    queryFn: () => client.request<LoginStatus>("mcp_login_status", { loginId }),
    enabled: ({ state }) => !isFinished(state.data ?? initial),
    refetchInterval: 2000,
    refetchIntervalInBackground: true,
    gcTime: 0,
  });
  const session: LoginSession = { ...initial, ...status };
  const isLocalLogin = session.isLocal ?? clientIsLocal;

  const notifySignedIn = useEffectEvent(onSignedIn);
  const signedIn = session.state === "done";
  useEffect(() => {
    if (signedIn) notifySignedIn();
  }, [signedIn]);

  const complete = useMutation({
    mutationFn: () => client.request<LoginStatus>("mcp_login_complete", { loginId, redirectUrl: redirectUrl.trim() }),
    onSuccess: async (next) => {
      // A status asked for before this must not land after it.
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<LoginStatus>(queryKey, (prev) => ({ ...prev, ...next }));
    },
  });
  const completing = complete.isPending;
  const completeLogin = () => {
    if (redirectUrl.trim() && !completing) complete.mutate();
  };

  const finished = isFinished(session);
  // Closed before it finished: the server stops waiting for the browser.
  const close = () => {
    if (!finished) void client.request("mcp_login_cancel", { loginId }).catch(() => undefined);
    onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !completing && close()}
      title={t("mcp.loginTitle", { name: session.server })}
      description={session.message}
      size="md"
      closeLabel={t("common.close")}
      error={complete.error?.message}
      footer={
        session.state === "done" ? (
          <Button onClick={onClose}>{t("common.done")}</Button>
        ) : (
          <Button variant="secondary" disabled={completing} onClick={close}>
            {finished ? t("common.close") : t("common.cancel")}
          </Button>
        )
      }
    >
      <div {...stylex.props(sharedStyles.form)}>
        {session.state === "done" ? (
          <div {...stylex.props(styles.loginDone)}>
            <Icon icon={IconCheckCircle2} size={18} />
            <span>{t("mcp.loginSuccess")}</span>
          </div>
        ) : (
          <>
            {session.authUrl && (
              <div {...stylex.props(styles.loginStep)}>
                <span {...stylex.props(mcpStyles.fieldLabel)}>{isLocalLogin ? t("mcp.loginLocalStep") : t("mcp.loginStep1")}</span>
                <Button
                  variant="secondary"
                  icon={<Icon icon={IconSquareArrowTopRight} size={14} />}
                  onClick={() => window.open(session.authUrl, "_blank", "noopener,noreferrer")}
                >
                  {t("mcp.openAuthPage")}
                </Button>
                {isLocalLogin && <small {...stylex.props(mcpStyles.fieldHint)}>{t("mcp.loginLocalHint")}</small>}
              </div>
            )}
            {!isLocalLogin && session.state === "waiting" && (
              <div {...stylex.props(styles.loginStep)}>
                <label {...stylex.props(mcpStyles.fieldLabel)} htmlFor="mcp-redirect">
                  {t("mcp.loginStep2")}
                </label>
                <div {...stylex.props(mcpStyles.kvRow, settingsStyles.fullWidth)}>
                  <TextField
                    id="mcp-redirect"
                    size="sm"
                    xstyle={mcpStyles.kvVal}
                    inputXstyle={sharedStyles.mono}
                    value={redirectUrl}
                    onChange={(e) => setRedirectUrl(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) completeLogin();
                    }}
                    placeholder="http://localhost:8765/callback?code=…"
                  />
                  <Button variant="primary" loading={completing} disabled={!redirectUrl.trim()} onClick={completeLogin}>
                    {t("mcp.redirectSubmit")}
                  </Button>
                </div>
                <small {...stylex.props(mcpStyles.fieldHint)}>{t("mcp.redirectHint")}</small>
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}

const styles = stylex.create({
  loginStep: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: 8,
    padding: 12,
    borderRadius: radii.md,
    backgroundColor: colors.tray,
    boxShadow: `inset 0 0 0 0.5px ${colors.line}`,
  },
  loginDone: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    paddingBlock: 12,
    paddingInline: 14,
    borderRadius: radii.md,
    backgroundColor: colors.okSoft,
    color: colors.ok,
    fontWeight: 500,
  },
});
