// 2-step OAuth sign-in modal with live status polling and remote loopback callback relay.

import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useRef, useState } from "react";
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
  const [session, setSession] = useState<LoginSession>(initial);
  const [redirectUrl, setRedirectUrl] = useState("");
  const [completing, setCompleting] = useState(false);
  const [error, setError] = useState("");
  const mountedRef = useRef(true);
  const signedInRef = useRef(false);
  const isLocalLogin = session.isLocal ?? clientIsLocal;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const notifySignedIn = useCallback(() => {
    if (signedInRef.current) return;
    signedInRef.current = true;
    onSignedIn();
  }, [onSignedIn]);

  useEffect(() => {
    if (session.state === "done" || session.state === "error") return;
    const loginId = session.loginId;
    let live = true;
    let inFlight = false;
    const timer = setInterval(() => {
      if (inFlight) return;
      inFlight = true;
      void client
        .request<{ state: LoginSession["state"]; authUrl?: string; message: string }>("mcp_login_status", { loginId })
        .then((next) => {
          if (!live) return;
          setSession((prev) => (prev.loginId === loginId ? { ...prev, ...next } : prev));
          if (next.state === "done") notifySignedIn();
        })
        .catch(() => undefined)
        .finally(() => {
          inFlight = false;
        });
    }, 2000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [session.loginId, session.state, client, notifySignedIn]);

  const completeLogin = async () => {
    if (!redirectUrl.trim() || completing) return;
    setCompleting(true);
    setError("");
    try {
      const res = await client.request<{ state: LoginSession["state"]; message: string }>("mcp_login_complete", {
        loginId: session.loginId,
        redirectUrl: redirectUrl.trim(),
      });
      if (!mountedRef.current) return;
      setSession((prev) => ({ ...prev, ...res }));
      if (res.state === "done") notifySignedIn();
    } catch (reason) {
      if (mountedRef.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (mountedRef.current) setCompleting(false);
    }
  };

  const finished = session.state === "done" || session.state === "error";
  // Closed before it finished: the server stops waiting for the browser.
  const close = () => {
    if (!finished) void client.request("mcp_login_cancel", { loginId: session.loginId }).catch(() => undefined);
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
      error={error}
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
                      if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229 && redirectUrl.trim() && !completing) {
                        void completeLogin();
                      }
                    }}
                    placeholder="http://localhost:8765/callback?code=…"
                  />
                  <Button variant="primary" loading={completing} disabled={!redirectUrl.trim()} onClick={() => void completeLogin()}>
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
