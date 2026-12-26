// One integration in the settings list: two quiet lines, the second saying what is wrong when something is; the
// menu and the switch on the right; and a drawer with where it points, what it reads, where it is allowed and its tools.

import * as stylex from "@stylexjs/stylex";
import { memo, useMemo, useState } from "react";
import { ScopeToggle } from "@/components/ScopeToggle";
import { Button } from "@/components/ui/Button";
import { CardRow } from "@/components/ui/Card";
import { IconButton } from "@/components/ui/IconButton";
import { DropdownMenu, type DropdownMenuItem } from "@/components/ui/Menu";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { Switch } from "@/components/ui/Switch";
import { TextField } from "@/components/ui/TextField";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowBoxLeft, IconDotGrid1x3Horizontal, IconKey1, IconMagnifyingGlass, IconPencil, IconSquareArrowTopRight, IconTrashCan } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { colors, fontSize, lineHeight, radii, shadows, typography } from "@/theme/tokens.stylex";
import type { McpProbeServer, McpProblem, McpRoleScope, McpServerConfig } from "../../client.ts";
import { CopyButton } from "../../components/CopyButton.tsx";
import { type Translate, useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { DrawerRow, DrawerSetting } from "../settings/DrawerRow.tsx";
import { settingsStyles } from "../settings/settings.styles.ts";
import { IntegrationLogo } from "./IntegrationLogo.tsx";
import { commandApp, type McpFix, mcpFix, mcpState, missingApp } from "./presets.ts";
import { toolExposureOf } from "./toolSwitches.ts";

export interface McpServerCardProps {
  item: McpServerConfig;
  probe?: McpProbeServer;
  probing?: boolean;
  divided?: boolean;
  /** A shared server for a member: they turn it on or off for themselves, sign in, pick its scopes; the rest is the owner's. */
  readOnly?: boolean;
  /** The name of the computer Gooko runs on, when it is not this one. */
  elsewhere?: string;
  onEdit: (item: McpServerConfig, fix?: McpFix) => void;
  onRetry: () => void;
  onDelete: (item: McpServerConfig) => void;
  onToggleEnabled: (item: McpServerConfig, enabled: boolean) => void;
  onChangeScopes: (item: McpServerConfig, scopes: McpRoleScope) => void;
  onSwitchTools: (item: McpServerConfig, tools: readonly string[], on: boolean) => void;
  onStartLogin: (serverName: string) => void;
  onLogout: (serverName: string) => void;
}

/** What went wrong, for the person; an error there are no words for shows as it came. */
function problemText(t: Translate, problem: McpProblem | undefined, error: string | undefined, host: string | undefined): string | undefined {
  const name = problem?.name ?? "";
  switch (problem?.kind) {
    case "command-missing": {
      const app = commandApp(name);
      if (!app) return host ? t("mcp.problemCommandMissingRemote", { name, host }) : t("mcp.problemCommandMissing", { name });
      return host ? t("mcp.problemAppMissingRemote", { app: app.name, host }) : t("mcp.problemAppMissing", { app: app.name });
    }
    case "gh-login":
      return host ? t("mcp.problemGhLoginRemote", { host }) : t("mcp.problemGhLogin");
    case "secret-missing":
      return t("mcp.problemSecretMissing", { name });
    case "env-missing":
      return t("mcp.problemEnvMissing", { name });
    case "value-failed":
      return t("mcp.problemValueFailed", { name });
    case "stopped":
      return t("mcp.problemStopped");
    case "unreachable":
      return t("mcp.problemUnreachable");
    case "timeout":
      return t("mcp.problemTimeout");
    case "key-refused":
      return t("mcp.problemKeyRefused");
    case "wrong-address":
      return t("mcp.problemWrongAddress");
    case "server-error":
      return t("mcp.problemServerError");
    default:
      return error;
  }
}

export const McpServerCard = memo(function McpServerCard({
  item,
  probe,
  probing,
  divided,
  readOnly,
  elsewhere,
  onEdit,
  onRetry,
  onDelete,
  onToggleEnabled,
  onChangeScopes,
  onSwitchTools,
  onStartLogin,
  onLogout,
}: McpServerCardProps) {
  const t = useT();
  const [toolSearch, setToolSearch] = useState("");

  const state = mcpState(item, probe, probing);
  const summary = item.summary ?? "";
  const problem = state === "failed" ? (problemText(t, probe?.problem, probe?.error, elsewhere) ?? t("mcp.stateError")) : undefined;

  // Downloaded here it would be on the wrong computer.
  const get = state === "failed" && !readOnly && !elsewhere ? missingApp(probe?.problem) : undefined;
  const fix = state === "failed" ? mcpFix(probe?.problem, Boolean(readOnly)) : undefined;

  const hiddenToolCount = useMemo(() => (probe?.tools ?? []).filter((tool) => toolExposureOf(item, tool.name) === "hidden").length, [probe, item]);

  const visibleTools = useMemo(() => {
    if (!probe) return [];
    const q = toolSearch.trim().toLowerCase();
    if (!q) return probe.tools;
    return probe.tools.filter((tool) => tool.name.toLowerCase().includes(q) || (tool.description ?? "").toLowerCase().includes(q));
  }, [probe, toolSearch]);

  const hiddenOfVisible = visibleTools.filter((tool) => toolExposureOf(item, tool.name) === "hidden").length;
  const switchVisible = (on: boolean) =>
    onSwitchTools(
      item,
      visibleTools.map((tool) => tool.name),
      on,
    );
  const modeNames = { codemode: t("mcp.expCodemode"), deferred: t("mcp.expDeferred"), direct: t("mcp.expDirect") };

  // Two lines and no badge: the second says what is wrong when something is, and a sign-in to do is a button. How it
  // loads and where it is allowed are details, unless it is allowed nowhere.
  const nowhere = !item.scopes.main && !item.scopes.session && !item.scopes.run;
  const subtitle = [item.description.trim() || summary, item.replacesShared && t("mcp.replacesShared"), nowhere && t("mcp.scopeNone")]
    .filter(Boolean)
    .join(" · ");
  const toolCount =
    item.enabled && probe?.state === "connected" && probe.tools.length > 0
      ? hiddenToolCount > 0
        ? t("mcp.toolsCountFiltered", { shown: probe.tools.length - hiddenToolCount, total: probe.tools.length })
        : t("mcp.expPartial", { count: probe.tools.length })
      : state === "connecting"
        ? t("status.connecting")
        : undefined;

  const menuItems = useMemo<DropdownMenuItem[]>(() => {
    const list: DropdownMenuItem[] = readOnly
      ? []
      : [
          {
            label: t("mcp.edit"),
            icon: <Icon icon={IconPencil} />,
            onSelect: () => onEdit(item),
          },
        ];
    if (item.enabled && (item.signIn === "out" || state === "sign-in")) {
      list.push({
        label: t("mcp.login"),
        icon: <Icon icon={IconKey1} />,
        onSelect: () => onStartLogin(item.name),
      });
    }
    if (item.signIn === "in") {
      list.push({
        label: t("mcp.logout"),
        icon: <Icon icon={IconArrowBoxLeft} />,
        onSelect: () => onLogout(item.name),
      });
    }
    if (!readOnly) {
      list.push({
        label: t("mcp.delete"),
        icon: <Icon icon={IconTrashCan} />,
        danger: true,
        divider: true,
        onSelect: () => onDelete(item),
      });
    }
    return list;
  }, [item, readOnly, state, onEdit, onDelete, onStartLogin, onLogout, t]);

  return (
    <DrawerRow
      divided={divided}
      icon={<IntegrationLogo server={item} off={!item.enabled} />}
      label={
        <span {...stylex.props(settingsStyles.label)}>
          <b {...stylex.props(settingsStyles.labelTitle, !item.enabled && settingsStyles.labelTitleOff)}>{item.name}</b>
          {problem ? (
            <small {...stylex.props(settingsStyles.labelDesc, styles.problem)}>{problem}</small>
          ) : (
            subtitle && <small {...stylex.props(settingsStyles.labelDesc, styles.rowSub)}>{subtitle}</small>
          )}
        </span>
      }
      meta={toolCount}
      controls={
        <>
          {state === "sign-in" && (
            <Button size="sm" variant="secondary" icon={<Icon icon={IconKey1} />} onClick={() => onStartLogin(item.name)}>
              {t("mcp.login")}
            </Button>
          )}
          {get && (
            <Button
              size="sm"
              variant="secondary"
              icon={<Icon icon={IconSquareArrowTopRight} />}
              onClick={() => window.open(get.url, "_blank", "noopener,noreferrer")}
            >
              {t("mcp.getApp", { app: get.name })}
            </Button>
          )}
          {fix === "retry" ? (
            <Button size="sm" variant={get ? "ghost" : "secondary"} loading={probing} onClick={onRetry}>
              {t("settings.retry")}
            </Button>
          ) : (
            fix && (
              <Button size="sm" variant="secondary" onClick={() => onEdit(item, fix)}>
                {t(fix.field === "key" || fix.field === "secret" ? "mcp.fixKey" : fix.field === "address" ? "mcp.fixAddress" : "mcp.fixForm")}
              </Button>
            )
          )}
          {menuItems.length > 0 && (
            <DropdownMenu
              aria-label={t("session.more")}
              align="end"
              items={menuItems}
              trigger={({ triggerProps }) => (
                <Tooltip content={t("session.more")} side="bottom">
                  <IconButton icon={IconDotGrid1x3Horizontal} size="sm" label={t("session.more")} title="" {...triggerProps} />
                </Tooltip>
              )}
            />
          )}
          <Switch aria-label={item.name} checked={item.enabled} onCheckedChange={(next) => onToggleEnabled(item, next)} />
        </>
      }
    >
      <div {...stylex.props(styles.drawerMeta)}>
        <span {...stylex.props(sharedStyles.mono, styles.drawerEndpoint)} title={summary}>
          {summary}
        </span>
        <CopyButton value={summary} label={t("composer.copy")} />
      </div>

      {/* The words of the server or of Pi, for whoever sets it up. */}
      {probe?.problem && probe.error && <p {...stylex.props(sharedStyles.mono, styles.drawerError)}>{probe.error}</p>}

      {item.secretNames && (
        <DrawerSetting label={t("mcp.secretNames")}>
          <span {...stylex.props(sharedStyles.mono, styles.drawerValue)}>{item.secretNames.join(", ")}</span>
        </DrawerSetting>
      )}

      <DrawerSetting label={t("mcp.scopeLabel")}>
        <ScopeToggle scopes={item.scopes} onChange={(scopes) => onChangeScopes(item, scopes)} />
      </DrawerSetting>

      {probe && probe.tools.length > 0 ? (
        <div {...stylex.props(styles.toolsWrap)}>
          <div {...stylex.props(styles.drawerToolsHead)}>
            <span>
              {hiddenToolCount > 0
                ? t("mcp.toolsHeadingFiltered", { total: probe.tools.length, hidden: hiddenToolCount })
                : t("mcp.toolsHeading", { count: probe.tools.length })}
            </span>
            {!readOnly && visibleTools.length > 1 && (
              <span {...stylex.props(styles.toolsAll)}>
                <Button size="sm" variant="ghost" disabled={hiddenOfVisible === 0} onClick={() => switchVisible(true)}>
                  {t("mcp.toolsAllOn")}
                </Button>
                <Button size="sm" variant="ghost" disabled={hiddenOfVisible === visibleTools.length} onClick={() => switchVisible(false)}>
                  {t("mcp.toolsAllOff")}
                </Button>
              </span>
            )}
          </div>
          {probe.tools.length > 8 && (
            <TextField
              xstyle={styles.toolSearch}
              aria-label={t("mcp.toolsSearch")}
              placeholder={t("mcp.toolsSearch")}
              prefix={<Icon icon={IconMagnifyingGlass} />}
              value={toolSearch}
              clearable
              onClear={() => setToolSearch("")}
              onChange={(e) => setToolSearch(e.target.value)}
            />
          )}
          {visibleTools.length === 0 ? (
            <div {...stylex.props(styles.drawerEmpty)}>{t("mcp.toolsNoMatch", { query: toolSearch.trim() })}</div>
          ) : (
            <ScrollArea maxHeight={280} fade xstyle={styles.tools}>
              {visibleTools.map((tool) => {
                const exposure = toolExposureOf(item, tool.name);
                // One that loads another way than the rest says so: set in mcp.json, or before there were switches.
                const mode = exposure === "hidden" || exposure === (item.exposure === "hidden" ? "codemode" : item.exposure) ? undefined : modeNames[exposure];
                return (
                  <CardRow key={tool.name} xstyle={styles.toolRow}>
                    <span {...stylex.props(styles.toolMeta)}>
                      <span {...stylex.props(styles.toolName, exposure === "hidden" && styles.toolNameHidden)} title={tool.name}>
                        {tool.name}
                      </span>
                      {tool.description && (
                        <span {...stylex.props(styles.toolDesc)} title={tool.description}>
                          {tool.description}
                        </span>
                      )}
                    </span>
                    {mode && <span {...stylex.props(styles.toolMode)}>{mode}</span>}
                    <Switch
                      size="sm"
                      aria-label={tool.name}
                      checked={exposure !== "hidden"}
                      disabled={readOnly}
                      onCheckedChange={(on) => onSwitchTools(item, [tool.name], on)}
                    />
                  </CardRow>
                );
              })}
            </ScrollArea>
          )}
        </div>
      ) : item.enabled && !probe ? (
        <div {...stylex.props(styles.drawerEmpty)}>{t(state === "connecting" ? "status.connecting" : "mcp.toolsUnprobed")}</div>
      ) : null}
    </DrawerRow>
  );
});

const styles = stylex.create({
  rowSub: {
    display: "block",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // Whole, however long: it is what the person has to read.
  problem: {
    color: colors.ink,
    overflowWrap: "anywhere",
  },
  drawerMeta: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingBlock: 8,
    paddingInline: 12,
    borderRadius: radii.sm,
    backgroundColor: colors.tray,
    boxShadow: shadows.hairlineInset,
  },
  drawerEndpoint: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
  drawerValue: {
    minWidth: 0,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.ink,
    overflowWrap: "anywhere",
  },
  drawerError: {
    margin: 0,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
    overflowWrap: "anywhere",
  },
  toolsWrap: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
  },
  drawerToolsHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    minHeight: 28,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    fontWeight: 500,
    color: colors.muted,
  },
  drawerEmpty: {
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
  toolSearch: {
    maxWidth: 260,
  },
  tools: {
    display: "flex",
    flexDirection: "column",
    maxHeight: 280,
    overflow: "hidden",
    borderRadius: radii.md,
    backgroundColor: colors.tray,
    boxShadow: shadows.hairlineInset,
  },
  toolRow: {
    minHeight: 38,
    paddingBlock: 6,
  },
  toolMeta: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    minWidth: 0,
    flex: 1,
  },
  toolName: {
    fontFamily: typography.mono,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    fontWeight: 500,
    color: colors.ink,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  toolNameHidden: { color: colors.muted },
  toolDesc: {
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  toolMode: {
    flexShrink: 0,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
  toolsAll: {
    display: "flex",
    gap: 2,
  },
});
