// One integration in the settings list: two quiet lines, with a badge and a sentence only when it needs the person; the
// menu and the switch on the right; and a drawer with where it points, what it reads, where it is allowed and its tools.

import * as stylex from "@stylexjs/stylex";
import { memo, useMemo, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { DropdownMenu, type DropdownMenuItem } from "@/components/ui/Menu";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { TextField } from "@/components/ui/TextField";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowBoxLeft, IconChevronDownMedium, IconDotGrid1x3Horizontal, IconKey1, IconMagnifyingGlass, IconPencil, IconTrashCan } from "@/icons/central";
import { rowHoverMarker } from "@/theme/markers.stylex";
import { sharedStyles } from "@/theme/shared.styles";
import { colors, layout, radii, typography } from "@/theme/tokens.stylex";
import type { McpExposure, McpProbeServer, McpProblem, McpRoleScope, McpServerConfig } from "../../client.ts";
import { CopyButton } from "../../components/CopyButton.tsx";
import { type Translate, useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { settingsStyles } from "../settings/settings.styles.ts";
import { McpScopeToggle } from "./McpScopeToggle.tsx";
import { isDefaultScopes, mcpState } from "./presets.ts";

export interface McpServerCardProps {
  item: McpServerConfig;
  probe?: McpProbeServer;
  probing?: boolean;
  divided?: boolean;
  /** A shared server for a member: they turn it on or off for themselves, sign in, pick its scopes; the rest is the owner's. */
  readOnly?: boolean;
  onEdit: (item: McpServerConfig) => void;
  onDelete: (item: McpServerConfig) => void;
  onToggleEnabled: (item: McpServerConfig, enabled: boolean) => void;
  onChangeScopes: (item: McpServerConfig, scopes: McpRoleScope) => void;
  onUpdateToolExposure: (item: McpServerConfig, toolName: string, value: string) => void;
  onStartLogin: (serverName: string) => void;
  onLogout: (serverName: string) => void;
}

/** What went wrong, for the person; an error there are no words for shows as it came. */
function problemText(t: Translate, problem: McpProblem | undefined, error: string | undefined): string | undefined {
  const name = problem?.name ?? "";
  switch (problem?.kind) {
    case "command-missing":
      return t("mcp.problemCommandMissing", { name });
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
  onEdit,
  onDelete,
  onToggleEnabled,
  onChangeScopes,
  onUpdateToolExposure,
  onStartLogin,
  onLogout,
}: McpServerCardProps) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const [toolSearch, setToolSearch] = useState("");

  // A loading mode other than the default shows as a badge; which tools are offered shows in the tool count.
  const nonDefaultExp = item.exposure === "deferred" ? t("mcp.expDeferred") : item.exposure === "direct" ? t("mcp.expDirect") : undefined;

  const state = mcpState(item, probe, probing);
  const summary = item.summary ?? "";
  const problem = state === "failed" ? problemText(t, probe?.problem, probe?.error) : undefined;

  const hiddenToolCount = useMemo(() => {
    if (!probe) return 0;
    return probe.tools.filter((tool) => {
      const override = item.toolExposure?.[tool.name] ?? "inherit";
      const eff = override === "inherit" ? (tool.exposure ?? item.exposure) : override;
      return eff === "hidden";
    }).length;
  }, [probe, item.exposure, item.toolExposure]);

  const visibleTools = useMemo(() => {
    if (!probe) return [];
    const q = toolSearch.trim().toLowerCase();
    if (!q) return probe.tools;
    return probe.tools.filter((tool) => tool.name.toLowerCase().includes(q) || (tool.description ?? "").toLowerCase().includes(q));
  }, [probe, toolSearch]);

  const toolOptions = useMemo(
    () => [
      { value: "inherit", label: t("mcp.toolInherit") },
      { value: "codemode", label: t("mcp.expCodemode") },
      { value: "deferred", label: t("mcp.expDeferred") },
      { value: "direct", label: t("mcp.expDirect") },
      { value: "hidden", label: t("mcp.expHidden") },
    ],
    [t],
  );

  const scopeSummary = useMemo(() => {
    const { main, session, run } = item.scopes;
    // Default scope (`main + session`, run off) stays silent to avoid noise.
    if (main && session && !run) return undefined;
    // The default plus routines: say only what was added.
    if (main && session && run) return t("mcp.scopeWithRun");
    const labels: string[] = [];
    if (main) labels.push(t("mcp.scopeMain"));
    if (session) labels.push(t("mcp.scopeSession"));
    if (run) labels.push(t("mcp.scopeRun"));
    return labels.length > 0 ? t("mcp.scopeOnly", { scopes: labels.join(t("common.listJoin")) }) : t("mcp.scopeNone");
  }, [item.scopes, t]);

  // Every row the same: the description on its own line, the tool count in one column before the chevron.
  // One badge at most, for what needs the person; how it loads and where it is allowed are details.
  const subtitle = [item.description.trim() || summary, item.replacesShared && t("mcp.replacesShared"), nonDefaultExp, scopeSummary]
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
            icon: <Icon icon={IconPencil} size={14} />,
            onSelect: () => onEdit(item),
          },
        ];
    if (item.enabled && (item.signIn === "out" || state === "sign-in")) {
      list.push({
        label: t("mcp.login"),
        icon: <Icon icon={IconKey1} size={14} />,
        onSelect: () => onStartLogin(item.name),
      });
    }
    if (item.signIn === "in") {
      list.push({
        label: t("mcp.logout"),
        icon: <Icon icon={IconArrowBoxLeft} size={14} />,
        onSelect: () => onLogout(item.name),
      });
    }
    if (!readOnly) {
      list.push({
        label: t("mcp.delete"),
        icon: <Icon icon={IconTrashCan} size={14} />,
        danger: true,
        divider: true,
        onSelect: () => onDelete(item),
      });
    }
    return list;
  }, [item, readOnly, state, onEdit, onDelete, onStartLogin, onLogout, t]);

  return (
    <div {...stylex.props(divided && settingsStyles.rowDivider)} data-off={!item.enabled ? "" : undefined} data-open={expanded ? "" : undefined}>
      <div {...stylex.props(styles.rowHead)}>
        <button type="button" {...stylex.props(styles.rowTrigger, rowHoverMarker)} aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          <span {...stylex.props(settingsStyles.label, styles.rowLabel, !item.enabled && settingsStyles.labelOff)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>
              <span {...stylex.props(sharedStyles.mono)}>{item.name}</span>
              {state === "sign-in" && <Badge tone="warning">{t("mcp.stateNeedsAuth")}</Badge>}
              {state === "failed" && <Badge tone="warning">{t("mcp.stateError")}</Badge>}
            </b>
            {subtitle && <small {...stylex.props(settingsStyles.labelDesc, styles.rowSub)}>{subtitle}</small>}
            {problem && <small {...stylex.props(settingsStyles.labelDesc, styles.problem)}>{problem}</small>}
          </span>
          <span {...stylex.props(styles.rowMeta)}>{toolCount}</span>
          <Icon icon={IconChevronDownMedium} size={13} className={stylex.props(styles.rowChevron, expanded && styles.rowChevronOpen).className} />
        </button>

        <span {...stylex.props(settingsStyles.control)}>
          {state === "sign-in" && (
            <Button size="sm" variant="secondary" icon={<Icon icon={IconKey1} size={13} />} onClick={() => onStartLogin(item.name)}>
              {t("mcp.login")}
            </Button>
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
        </span>
      </div>

      <div {...stylex.props(styles.rowBody, expanded && styles.rowBodyOpen)} data-open={expanded ? "true" : "false"} inert={!expanded}>
        <div {...stylex.props(styles.rowClip)}>
          <div {...stylex.props(styles.rowDrawer)}>
            <div {...stylex.props(styles.drawerMeta)}>
              <span {...stylex.props(sharedStyles.mono, styles.drawerEndpoint)} title={summary}>
                {item.transport === "http" ? "HTTP" : "stdio"} · {summary}
              </span>
              <CopyButton value={summary} label={t("composer.copy")} />
            </div>

            {/* The words of the server or of Pi, for whoever sets it up. */}
            {probe?.problem && probe.error && <p {...stylex.props(sharedStyles.mono, styles.drawerError)}>{probe.error}</p>}

            {item.secretNames && (
              <div {...stylex.props(styles.drawerRow)}>
                <span {...stylex.props(styles.drawerLabel)}>{t("mcp.secretNames")}</span>
                <span {...stylex.props(sharedStyles.mono, styles.drawerValue)}>{item.secretNames.join(", ")}</span>
              </div>
            )}

            <div {...stylex.props(styles.drawerRow)}>
              <span {...stylex.props(styles.drawerLabel)}>{t("mcp.scopeLabel")}</span>
              <McpScopeToggle scopes={item.scopes} onChange={(scopes) => onChangeScopes(item, scopes)} />
            </div>

            {probe && probe.tools.length > 0 ? (
              <div {...stylex.props(styles.toolsWrap)}>
                <div {...stylex.props(styles.drawerToolsHead)}>
                  <span>
                    {hiddenToolCount > 0
                      ? t("mcp.toolsHeadingFiltered", { total: probe.tools.length, hidden: hiddenToolCount })
                      : t("mcp.toolsHeading", { count: probe.tools.length })}
                  </span>
                </div>
                {probe.tools.length > 8 && (
                  <TextField
                    xstyle={styles.toolSearch}
                    size="sm"
                    aria-label={t("mcp.toolsSearch")}
                    placeholder={t("mcp.toolsSearch")}
                    prefix={<Icon icon={IconMagnifyingGlass} size={13} />}
                    value={toolSearch}
                    clearable
                    onClear={() => setToolSearch("")}
                    onChange={(e) => setToolSearch(e.target.value)}
                  />
                )}
                {visibleTools.length === 0 ? (
                  <div {...stylex.props(styles.drawerEmpty)}>{t("mcp.noMatch", { query: toolSearch.trim() })}</div>
                ) : (
                  <ScrollArea maxHeight={280} fade xstyle={styles.tools}>
                    {visibleTools.map((tool, index) => {
                      const override: "inherit" | McpExposure = item.toolExposure?.[tool.name] ?? "inherit";
                      const effective = override === "inherit" ? (tool.exposure ?? item.exposure) : override;
                      return (
                        <div
                          key={tool.name}
                          {...stylex.props(styles.toolRow, index > 0 && styles.toolRowDivider)}
                          data-hidden={effective === "hidden" ? "" : undefined}
                        >
                          <span {...stylex.props(styles.toolMeta, effective === "hidden" && styles.toolMetaHidden)}>
                            <span {...stylex.props(styles.toolName)} title={tool.name}>
                              {tool.name}
                            </span>
                            {tool.description && (
                              <span {...stylex.props(styles.toolDesc)} title={tool.description}>
                                {tool.description}
                              </span>
                            )}
                          </span>
                          <Select
                            size="sm"
                            xstyle={styles.toolSelect}
                            aria-label={tool.name}
                            value={override}
                            disabled={readOnly}
                            options={toolOptions}
                            onChange={(val) => onUpdateToolExposure(item, tool.name, val)}
                          />
                        </div>
                      );
                    })}
                  </ScrollArea>
                )}
              </div>
            ) : item.enabled && !probe ? (
              <div {...stylex.props(styles.drawerEmpty)}>{t(state === "connecting" ? "status.connecting" : "mcp.toolsUnprobed")}</div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
});

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;

const styles = stylex.create({
  rowHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    minHeight: 58,
    paddingTop: 0,
    paddingRight: 14,
    paddingBottom: 0,
    paddingLeft: 0,
  },
  rowTrigger: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingTop: 11,
    paddingRight: 4,
    paddingBottom: 11,
    paddingLeft: 16,
    borderWidth: 0,
    backgroundColor: "transparent",
    textAlign: "left",
    color: "inherit",
  },
  rowSub: {
    display: "block",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  rowChevron: {
    flexShrink: 0,
    color: {
      default: colors.faint,
      [stylex.when.ancestor(":hover", rowHoverMarker)]: colors.muted,
    },
    transitionProperty: { default: "rotate, color", [REDUCED_MOTION]: "none" },
    transitionDuration: "220ms, 140ms",
    transitionTimingFunction: `${layout.ease}, ease`,
  },
  rowChevronOpen: {
    rotate: "180deg",
  },
  rowLabel: {
    flex: 1,
  },
  rowMeta: {
    flexShrink: 0,
    minWidth: 76,
    textAlign: "right",
    fontSize: 12,
    lineHeight: "17px",
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  // Whole, however long: it is what the person has to read.
  problem: {
    color: colors.ink,
    overflowWrap: "anywhere",
  },
  rowBody: {
    display: "grid",
    gridTemplateRows: "0fr",
    opacity: 0,
    transitionProperty: { default: "grid-template-rows, opacity", [REDUCED_MOTION]: "none" },
    transitionDuration: "240ms, 180ms",
    transitionTimingFunction: `${layout.ease}, ease`,
  },
  rowBodyOpen: {
    gridTemplateRows: "1fr",
    opacity: 1,
  },
  rowClip: {
    minHeight: 0,
    overflow: "hidden",
  },
  rowDrawer: {
    display: "flex",
    flexDirection: "column",
    gap: 10,
    paddingTop: 2,
    paddingRight: 16,
    paddingBottom: 14,
    paddingLeft: 16,
  },
  drawerMeta: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingBlock: 7,
    paddingInline: 10,
    borderRadius: radii.sm,
    backgroundColor: colors.tray,
    boxShadow: `inset 0 0 0 0.5px ${colors.line}`,
  },
  drawerEndpoint: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: 11.5,
    color: colors.muted,
  },
  drawerRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
  },
  drawerLabel: {
    fontSize: 12,
    color: colors.muted,
  },
  drawerValue: {
    minWidth: 0,
    fontSize: 11.5,
    color: colors.ink,
    overflowWrap: "anywhere",
  },
  drawerError: {
    margin: 0,
    fontSize: 11.5,
    lineHeight: "17px",
    color: colors.muted,
    overflowWrap: "anywhere",
  },
  toolsWrap: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
  },
  drawerToolsHead: {
    fontSize: 12,
    fontWeight: 500,
    color: colors.muted,
  },
  drawerEmpty: {
    fontSize: 12,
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
    boxShadow: `inset 0 0 0 0.5px ${colors.line}`,
  },
  toolRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingTop: 6,
    paddingRight: 10,
    paddingBottom: 6,
    paddingLeft: 12,
    minHeight: 38,
  },
  toolRowDivider: {
    borderTopWidth: 0.5,
    borderTopStyle: "solid",
    borderTopColor: colors.line,
  },
  toolMeta: {
    display: "flex",
    flexDirection: "column",
    gap: 1,
    minWidth: 0,
    flex: 1,
  },
  toolMetaHidden: {
    opacity: 0.5,
  },
  toolName: {
    fontFamily: typography.mono,
    fontSize: 12,
    fontWeight: 500,
    color: colors.ink,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  toolDesc: {
    fontSize: 11.5,
    color: colors.muted,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  toolSelect: {
    flexShrink: 0,
    width: 104,
  },
});
