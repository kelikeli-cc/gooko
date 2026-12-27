// Above the composer: one line for each MCP server the conversation needs a sign-in for (a call Pi refused, or a server
// an assistant just set up), with "Sign in" and "Not now". The sign-in dialog lives here, not in the line: the server
// takes the line away as soon as the sign-in is done, while the dialog still shows it went through.
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconCrossMedium, IconKey1 } from "@/icons/central";
import { colors, fontSize, lineHeight, radii } from "@/theme/tokens.stylex";
import type { GookoClient, McpSignInNotice } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { conversationStyles } from "../conversation/conversation.styles.ts";
import { type LoginSession, McpLoginDialog } from "./McpLoginDialog.tsx";

export function McpSignInDock({ client, conversationId, notices }: { client: GookoClient; conversationId: string; notices: readonly McpSignInNotice[] }) {
  const t = useT();
  const [starting, setStarting] = useState<string>();
  const [session, setSession] = useState<LoginSession>();

  const signIn = async (server: string) => {
    if (starting) return;
    setStarting(server);
    try {
      const res = await client.request("mcp.login.start", { name: server });
      setSession({ server, ...res });
      if (res.authUrl) window.open(res.authUrl, "_blank", "noopener,noreferrer");
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setStarting(undefined);
    }
  };

  const dismiss = async (server: string) => {
    try {
      await client.request("mcp.login.dismiss", { conversationId: conversationId, server });
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    }
  };

  return (
    <>
      {notices.map((notice) => (
        <div key={notice.server} {...stylex.props(conversationStyles.decisionDock)}>
          <div {...stylex.props(styles.line)} role="status">
            <span {...stylex.props(styles.icon)}>
              <Icon icon={IconKey1} />
            </span>
            <span {...stylex.props(styles.text)}>{t(notice.resumes ? "mcp.signInResumes" : "mcp.signInNeeded", { name: notice.server })}</span>
            <Button size="sm" variant="secondary" loading={starting === notice.server} onClick={() => void signIn(notice.server)}>
              {t("mcp.login")}
            </Button>
            <Tooltip content={t("mcp.signInLater")}>
              <IconButton icon={IconCrossMedium} size="sm" label={t("mcp.signInLater")} title="" onClick={() => void dismiss(notice.server)} />
            </Tooltip>
          </div>
        </div>
      ))}
      {session && <McpLoginDialog key={session.loginId} client={client} initial={session} onClose={() => setSession(undefined)} onSignedIn={() => undefined} />}
    </>
  );
}

const styles = stylex.create({
  line: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
    paddingBlock: 6,
    paddingInlineStart: 10,
    paddingInlineEnd: 6,
    borderRadius: radii.md,
    backgroundColor: colors.warnSoft,
  },
  icon: {
    display: "inline-flex",
    flexShrink: 0,
    color: colors.warn,
  },
  text: {
    flex: 1,
    minWidth: 0,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    color: colors.text,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});
