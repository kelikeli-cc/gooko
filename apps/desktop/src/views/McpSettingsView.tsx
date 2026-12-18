// Settings -> Connections (MCP): the shared servers and the person's own (src/mcp/layers.ts) inside one unified grouped card with
// monochrome metadata, abnormal/non-default badges only, expandable inline drawers (endpoint, scopes, tools), and OAuth.

import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { AlertDialog } from "@/components/ui/Dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { IconButton } from "@/components/ui/IconButton";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowDownWall, IconArrowRotateClockwise, IconMagnifyingGlass, IconPlugin1, IconPlusLarge } from "@/icons/central";
import { type GookoClient, type McpExposure, type McpProbeServer, type McpRoleScope, type McpServerConfig, useClient } from "../client.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { McpDiscoverDialog } from "./mcp/McpDiscoverDialog.tsx";
import { McpEditorDialog } from "./mcp/McpEditorDialog.tsx";
import { type LoginSession, McpLoginDialog } from "./mcp/McpLoginDialog.tsx";
import { McpPresetGrid } from "./mcp/McpPresetGrid.tsx";
import { McpServerCard } from "./mcp/McpServerCard.tsx";
import { mcpStyles } from "./mcp/mcp.styles.ts";
import type { RemotePreset } from "./mcp/presets.ts";
import { SettingsPageHeader, SettingsSectionHeader } from "./settings/SettingsHeader.tsx";
import { CardSkeleton } from "./settings/SettingsSkeletons.tsx";
import { settingsStyles } from "./settings/settings.styles.ts";

export function McpSettingsView({ client }: { client: GookoClient }) {
  const t = useT();
  const isLocal = useClient(client, () => client.isLocal);
  // Shared servers are the owner's to change; a member turns one off for themselves, signs in, picks its scopes.
  const owner = useClient(client, () => client.selfInfo?.user.role !== "member");
  const [servers, setServers] = useState<McpServerConfig[]>();
  const [probes, setProbes] = useState<Record<string, McpProbeServer>>({});
  const [probing, setProbing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");

  const [editorState, setEditorState] = useState<{ open: true; editing?: McpServerConfig; preset?: RemotePreset }>();
  const [discoverOpen, setDiscoverOpen] = useState(false);
  const [loginSession, setLoginSession] = useState<LoginSession>();
  const [deleting, setDeleting] = useState<McpServerConfig>();
  const mountedRef = useRef(true);
  const serversRef = useRef<McpServerConfig[] | undefined>(servers);
  serversRef.current = servers;
  const serversSeqRef = useRef(0);
  const probeSeqRef = useRef(0);
  const serverQueueRef = useRef(new Map<string, Promise<void>>());
  const loginStartingRef = useRef(false);

  const enqueueServerOp = useCallback((name: string, fn: () => Promise<void>) => {
    const prev = serverQueueRef.current.get(name) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    serverQueueRef.current.set(name, next);
    void next.finally(() => {
      if (serverQueueRef.current.get(name) === next) serverQueueRef.current.delete(name);
    });
    return next;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchServers = useCallback(async () => {
    const seq = ++serversSeqRef.current;
    const res = await client.request<{ servers: McpServerConfig[] }>("list_mcp");
    if (mountedRef.current && seq === serversSeqRef.current) setServers(res.servers);
    return res.servers;
  }, [client]);

  const runProbe = useCallback(
    async (silent = false) => {
      const seq = ++probeSeqRef.current;
      setProbing(true);
      try {
        const res = await client.request<{ servers: McpProbeServer[]; errors: string[] }>("probe_mcp", {});
        if (!mountedRef.current || seq !== probeSeqRef.current) return;
        const map: Record<string, McpProbeServer> = {};
        for (const s of res.servers) map[s.name] = s;
        setProbes(map);
      } catch (reason) {
        if (mountedRef.current && seq === probeSeqRef.current && !silent) {
          toast.error(reason instanceof Error ? reason.message : String(reason));
        }
      } finally {
        if (mountedRef.current && seq === probeSeqRef.current) setProbing(false);
      }
    },
    [client],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt is the retry trigger
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError("");
    fetchServers()
      .then((list) => {
        if (live && list.some((s) => s.enabled)) void runProbe(true);
      })
      .catch((reason) => {
        if (live) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [fetchServers, runProbe, attempt]);

  const handleEdit = useCallback((item: McpServerConfig) => setEditorState({ open: true, editing: item }), []);
  const handleDelete = useCallback((item: McpServerConfig) => setDeleting(item), []);

  const handleToggleEnabled = useCallback(
    (item: McpServerConfig, nextEnabled: boolean) => {
      // The switch moves at once; a failure puts the host's state back (the refetch below).
      setServers((prev) => prev?.map((s) => (s.name === item.name ? { ...s, enabled: nextEnabled } : s)));
      void enqueueServerOp(item.name, async () => {
        try {
          await client.request("toggle_mcp", { name: item.name, enabled: nextEnabled, layer: item.layer });
          if (!mountedRef.current) return;
          await fetchServers();
          if (!mountedRef.current) return;
          if (nextEnabled) {
            void runProbe(true);
          } else {
            setProbes((prev) => {
              if (!(item.name in prev)) return prev;
              const next = { ...prev };
              delete next[item.name];
              return next;
            });
          }
        } catch (reason) {
          if (!mountedRef.current) return;
          setServers((prev) => prev?.map((s) => (s.name === item.name ? { ...s, enabled: !nextEnabled } : s)));
          toast.error(reason instanceof Error ? reason.message : String(reason));
          await fetchServers().catch(() => undefined);
        }
      });
    },
    [client, enqueueServerOp, fetchServers, runProbe],
  );

  const handleToggleScope = useCallback(
    (item: McpServerConfig, key: keyof McpRoleScope) => {
      void enqueueServerOp(item.name, async () => {
        const latest = serversRef.current?.find((s) => s.name === item.name) ?? item;
        const scopes = { ...latest.scopes, [key]: !latest.scopes[key] };
        // The chip moves at once; the refetch keeps the host's word, failure or not.
        setServers((prev) => prev?.map((s) => (s.name === item.name ? { ...s, scopes } : s)));
        try {
          // Scopes are the person's own, whichever layer the server is in.
          await client.request("save_mcp", { name: latest.name, layer: latest.layer, scopes, scopesOnly: true });
        } catch (reason) {
          if (mountedRef.current) setServers((prev) => prev?.map((s) => (s.name === item.name ? { ...s, scopes: latest.scopes } : s)));
          if (mountedRef.current) toast.error(reason instanceof Error ? reason.message : String(reason));
        }
        if (mountedRef.current) await fetchServers().catch(() => undefined);
      });
    },
    [client, enqueueServerOp, fetchServers],
  );

  const handleUpdateToolExposure = useCallback(
    (item: McpServerConfig, toolName: string, value: string) => {
      void enqueueServerOp(item.name, async () => {
        const latest = serversRef.current?.find((s) => s.name === item.name) ?? item;
        const nextMap: Record<string, McpExposure> = { ...(latest.toolExposure ?? {}) };
        if (value === "inherit") delete nextMap[toolName];
        else nextMap[toolName] = value as McpExposure;
        try {
          await client.request("save_mcp", { ...latest, toolExposure: nextMap });
          if (mountedRef.current) await fetchServers();
        } catch (reason) {
          if (mountedRef.current) toast.error(reason instanceof Error ? reason.message : String(reason));
        }
      });
    },
    [client, enqueueServerOp, fetchServers],
  );

  const handleStartLogin = useCallback(
    async (serverName: string) => {
      if (loginStartingRef.current) return;
      loginStartingRef.current = true;
      try {
        const res = await client.request<Omit<LoginSession, "server">>("mcp_login_start", { name: serverName });
        if (!mountedRef.current) return;
        setLoginSession({ server: serverName, ...res });
        if (res.authUrl) window.open(res.authUrl, "_blank", "noopener,noreferrer");
      } catch (reason) {
        if (mountedRef.current) toast.error(reason instanceof Error ? reason.message : String(reason));
      } finally {
        loginStartingRef.current = false;
      }
    },
    [client],
  );

  const handleLogout = useCallback(
    async (serverName: string) => {
      try {
        await client.request("mcp_logout", { name: serverName });
        await fetchServers();
        void runProbe(true);
      } catch (reason) {
        toast.error(reason instanceof Error ? reason.message : String(reason));
      }
    },
    [client, fetchServers, runProbe],
  );

  const handleSignedIn = useCallback(() => {
    void fetchServers().then(() => runProbe(true));
  }, [fetchServers, runProbe]);

  const confirmDelete = async () => {
    if (!deleting) return;
    const target = deleting;
    await client.request("delete_mcp", { name: target.name, layer: target.layer });
    setDeleting(undefined);
    await fetchServers();
  };

  const filtered = useMemo(() => {
    if (!servers) return [];
    const q = query.trim().toLowerCase();
    if (!q) return servers;
    return servers.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.description ?? "").toLowerCase().includes(q) ||
        (s.url ?? "").toLowerCase().includes(q) ||
        (s.command ?? "").toLowerCase().includes(q),
    );
  }, [servers, query]);

  const hasServers = Boolean(servers && servers.length > 0);

  return (
    <>
      <SettingsPageHeader
        title={t("mcp.title")}
        action={
          hasServers ? (
            <>
              <Tooltip content={t("mcp.probe")} side="bottom">
                <IconButton
                  icon={<Icon icon={IconArrowRotateClockwise} size={15} className={stylex.props(probing && settingsStyles.spinIcon).className} />}
                  label={t("mcp.probe")}
                  title=""
                  disabled={probing}
                  onClick={() => void runProbe(false)}
                />
              </Tooltip>
              <Button size="sm" variant="secondary" icon={<Icon icon={IconArrowDownWall} size={14} />} onClick={() => setDiscoverOpen(true)}>
                {isLocal ? t("mcp.discoverLocal") : t("mcp.discoverRemote")}
              </Button>
              <Button size="sm" variant="primary" icon={<Icon icon={IconPlusLarge} size={14} />} onClick={() => setEditorState({ open: true })}>
                {t("mcp.add")}
              </Button>
            </>
          ) : undefined
        }
      />

      {servers && servers.length >= 6 && (
        <div {...stylex.props(settingsStyles.barHeader)}>
          <TextField
            xstyle={settingsStyles.search}
            size="sm"
            aria-label={t("mcp.searchServers")}
            placeholder={t("mcp.searchServers")}
            prefix={<Icon icon={IconMagnifyingGlass} size={14} />}
            value={query}
            clearable
            onClear={() => setQuery("")}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      )}

      {loading ? (
        <CardSkeleton rows={3} variant="list" label={t("chat.loading")} xstyle={mcpStyles.list} />
      ) : error && !servers ? (
        <section {...stylex.props(settingsStyles.card, mcpStyles.list)}>
          <div {...stylex.props(settingsStyles.row)}>
            <span {...stylex.props(settingsStyles.label)}>
              <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.loadFailed")}</b>
              <small {...stylex.props(settingsStyles.labelDesc, settingsStyles.errorText)}>{error}</small>
            </span>
            <Button size="sm" variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
              {t("settings.retry")}
            </Button>
          </div>
        </section>
      ) : !servers || servers.length === 0 ? (
        <EmptyState
          icon={IconPlugin1}
          title={t("mcp.empty")}
          text={t("mcp.emptyHint")}
          xstyle={settingsStyles.empty}
          action={
            <span {...stylex.props(settingsStyles.control)}>
              <Button size="sm" variant="secondary" icon={<Icon icon={IconArrowDownWall} size={14} />} onClick={() => setDiscoverOpen(true)}>
                {isLocal ? t("mcp.discoverLocal") : t("mcp.discoverRemote")}
              </Button>
              <Button size="sm" variant="primary" icon={<Icon icon={IconPlusLarge} size={14} />} onClick={() => setEditorState({ open: true })}>
                {t("mcp.add")}
              </Button>
            </span>
          }
        />
      ) : filtered.length === 0 ? (
        <EmptyState bare icon={IconPlugin1} title={t("mcp.noMatch", { query })} xstyle={settingsStyles.empty} />
      ) : (
        [
          { key: "shared", items: filtered.filter((s) => s.layer === "shared") },
          { key: "personal", items: filtered.filter((s) => s.layer !== "shared") },
        ]
          .filter((group) => group.items.length > 0)
          .map((group) => (
            <section key={group.key} aria-label={t(group.key === "shared" ? "mcp.layerShared" : "mcp.layerPersonal")}>
              {filtered.some((s) => s.layer === "shared") && (
                <SettingsSectionHeader
                  title={t(group.key === "shared" ? "mcp.layerShared" : "mcp.layerPersonal")}
                  description={group.key === "shared" ? t(owner ? "mcp.sharedSubOwner" : "mcp.sharedSub") : undefined}
                />
              )}
              <div {...stylex.props(settingsStyles.card, mcpStyles.list)}>
                {group.items.map((item, index) => (
                  <McpServerCard
                    key={item.name}
                    item={item}
                    probe={probes[item.name]}
                    probing={probing}
                    divided={index > 0}
                    readOnly={item.layer === "shared" && !owner}
                    onEdit={handleEdit}
                    onDelete={handleDelete}
                    onToggleEnabled={handleToggleEnabled}
                    onToggleScope={handleToggleScope}
                    onUpdateToolExposure={handleUpdateToolExposure}
                    onStartLogin={handleStartLogin}
                    onLogout={handleLogout}
                  />
                ))}
              </div>
            </section>
          ))
      )}

      {servers && <McpPresetGrid servers={servers} onPick={(preset) => setEditorState({ open: true, preset })} />}

      {editorState && (
        <McpEditorDialog
          client={client}
          editing={editorState.editing}
          preset={editorState.preset}
          onClose={() => setEditorState(undefined)}
          onSaved={(enabled) => {
            setEditorState(undefined);
            void fetchServers().then(() => {
              if (enabled) void runProbe(true);
            });
          }}
          onImported={() => {
            setEditorState(undefined);
            void fetchServers().then(() => runProbe(true));
          }}
        />
      )}

      {discoverOpen && (
        <McpDiscoverDialog
          client={client}
          onClose={() => setDiscoverOpen(false)}
          onImported={() => {
            setDiscoverOpen(false);
            void fetchServers().then(() => runProbe(true));
          }}
        />
      )}

      {loginSession && (
        <McpLoginDialog
          key={loginSession.loginId}
          client={client}
          initial={loginSession}
          onClose={() => setLoginSession(undefined)}
          onSignedIn={handleSignedIn}
        />
      )}

      <AlertDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => !open && setDeleting(undefined)}
        title={t("mcp.deleteTitle", { name: deleting?.name ?? "" })}
        description={t("mcp.deleteBody")}
        cancelLabel={t("common.cancel")}
        confirmLabel={t("mcp.delete")}
        danger
        onConfirm={confirmDelete}
      />
    </>
  );
}
