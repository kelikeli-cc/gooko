// Settings → Integrations: the person's own servers and the shared ones (src/mcp/layers.ts), with the dialogs to
// add, import, change, sign in to and delete one.

import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { AlertDialog } from "@/components/ui/Dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { IconButton } from "@/components/ui/IconButton";
import { DropdownMenu } from "@/components/ui/Menu";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import { useHostPlace } from "@/hostPlace.ts";
import { IconArrowRotateClockwise, IconDotGrid1x3Horizontal, IconMagnifyingGlass, IconPlugin1, IconPlusLarge } from "@/icons/central";
import { type GookoClient, type McpProbeServer, type McpRoleScope, type McpServerConfig, useClient } from "../client.ts";
import { type Translate, useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { McpAddDialog } from "./mcp/McpAddDialog.tsx";
import { McpDiscoverDialog } from "./mcp/McpDiscoverDialog.tsx";
import { McpEditorDialog } from "./mcp/McpEditorDialog.tsx";
import { type LoginSession, McpLoginDialog } from "./mcp/McpLoginDialog.tsx";
import { McpServerCard } from "./mcp/McpServerCard.tsx";
import { mcpStyles } from "./mcp/mcp.styles.ts";
import { type McpFix, mcpGroups, type RemotePreset } from "./mcp/presets.ts";
import { withToolsOn } from "./mcp/toolSwitches.ts";
import { MAC_APPS, MacAppsSection } from "./settings/MacAppsSection.tsx";
import { errorText } from "./settings/queries.ts";
import { SettingsPageHeader, SettingsSectionHeader } from "./settings/SettingsHeader.tsx";
import { CardSkeleton } from "./settings/SettingsSkeletons.tsx";
import { settingsStyles } from "./settings/settings.styles.ts";
import { useHasOtherPeople } from "./settings/useHasOtherPeople.ts";

/** What goes with an integration, and what stays (src/mcp/requests.ts mcp.delete). */
function deleteText(t: Translate, server: McpServerConfig, hasOthers: boolean): string {
  const body = t(server.layer === "shared" && hasOthers ? "mcp.deleteBodyShared" : server.replacesShared ? "mcp.deleteBodyReplaces" : "mcp.deleteBody");
  return server.secretNames ? t("mcp.deleteBodySecrets", { body, names: server.secretNames.join(", ") }) : body;
}

export function McpSettingsView({ client }: { client: GookoClient }) {
  const t = useT();
  const { isLocal, host } = useHostPlace(client);
  // Shared servers are the owner's to change; a member turns one off for themselves, signs in, picks its scopes.
  const owner = useClient(client, () => client.selfInfo?.user.role !== "member");
  const hasOthers = useHasOtherPeople(client);
  const [servers, setServers] = useState<readonly McpServerConfig[]>();
  const [probes, setProbes] = useState<Record<string, McpProbeServer>>({});
  const [probeErrors, setProbeErrors] = useState<readonly string[]>([]);
  const [probing, setProbing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");

  const [editorState, setEditorState] = useState<{ editing?: McpServerConfig; fix?: McpFix }>();
  /** The text its box opens with. */
  const [adding, setAdding] = useState<string>();
  const [discoverOpen, setDiscoverOpen] = useState(false);
  const [loginSession, setLoginSession] = useState<LoginSession>();
  const [deleting, setDeleting] = useState<McpServerConfig>();
  const mountedRef = useRef(true);
  const serversRef = useRef<readonly McpServerConfig[] | undefined>(servers);
  serversRef.current = servers;
  const serversSeqRef = useRef(0);
  const probeSeqRef = useRef(0);
  const serverQueueRef = useRef(new Map<string, Promise<void>>());
  const loginStartingRef = useRef(false);

  const enqueueServerOp = useCallback((name: string, fn: (last: () => boolean) => Promise<void>) => {
    const prev = serverQueueRef.current.get(name) ?? Promise.resolve();
    // `last`: nothing waits behind it, so a refetch puts back no switch that is still to be saved.
    const next: Promise<void> = prev.catch(() => undefined).then(() => fn(() => serverQueueRef.current.get(name) === next));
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
    const res = await client.request("mcp.list");
    if (mountedRef.current && seq === serversSeqRef.current) setServers(res.servers);
    return res.servers;
  }, [client]);

  const runProbe = useCallback(
    async (silent = false) => {
      const seq = ++probeSeqRef.current;
      setProbing(true);
      try {
        const res = await client.request("mcp.probe");
        if (!mountedRef.current || seq !== probeSeqRef.current) return;
        const map: Record<string, McpProbeServer> = {};
        for (const s of res.servers) map[s.name] = s;
        setProbes(map);
        setProbeErrors(res.errors);
      } catch (reason) {
        if (mountedRef.current && seq === probeSeqRef.current && !silent) {
          toast.error(errorText(reason));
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
        if (live) setError(errorText(reason));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [fetchServers, runProbe, attempt]);

  const handleEdit = useCallback((item: McpServerConfig, fix?: McpFix) => setEditorState({ editing: item, fix }), []);
  const handleDelete = useCallback((item: McpServerConfig) => setDeleting(item), []);

  const handleToggleEnabled = useCallback(
    (item: McpServerConfig, nextEnabled: boolean) => {
      // The switch moves at once; a failure puts the host's state back (the refetch below).
      setServers((prev) => prev?.map((s) => (s.name === item.name ? { ...s, enabled: nextEnabled } : s)));
      void enqueueServerOp(item.name, async () => {
        try {
          await client.request("mcp.setEnabled", { name: item.name, enabled: nextEnabled, layer: item.layer });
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
          toast.error(errorText(reason));
          await fetchServers().catch(() => undefined);
        }
      });
    },
    [client, enqueueServerOp, fetchServers, runProbe],
  );

  const handleChangeScopes = useCallback(
    (item: McpServerConfig, scopes: McpRoleScope) => {
      // The chip moves at once; the refetch keeps the host's word, failure or not.
      setServers((prev) => prev?.map((s) => (s.name === item.name ? { ...s, scopes } : s)));
      void enqueueServerOp(item.name, async () => {
        try {
          // Scopes are the person's own, whichever layer the server is in.
          await client.request("mcp.save", { name: item.name, layer: item.layer, scopes, scopesOnly: true });
        } catch (reason) {
          if (mountedRef.current) toast.error(errorText(reason));
        }
        if (mountedRef.current) await fetchServers().catch(() => undefined);
      });
    },
    [client, enqueueServerOp, fetchServers],
  );

  const handleSwitchTools = useCallback(
    (item: McpServerConfig, tools: readonly string[], on: boolean) => {
      const switched = (s: McpServerConfig): McpServerConfig => (s.name === item.name ? { ...s, toolExposure: withToolsOn(s, tools, on) } : s);
      // The switches move at once; the refetch keeps the host's word, failure or not.
      setServers((prev) => prev?.map(switched));
      void enqueueServerOp(item.name, async (last) => {
        // Applied to the latest again: an earlier save's refetch may have put this one back.
        const latest = switched(serversRef.current?.find((s) => s.name === item.name) ?? item);
        try {
          // What the server only tells of one is not part of what is saved.
          const { hasOAuthToken: _token, replacesShared: _replaces, secretNames: _secrets, signIn: _signIn, summary: _summary, ...config } = latest;
          await client.request("mcp.save", config);
        } catch (reason) {
          if (mountedRef.current) toast.error(errorText(reason));
        }
        if (mountedRef.current && last()) await fetchServers().catch(() => undefined);
      });
    },
    [client, enqueueServerOp, fetchServers],
  );

  const handleStartLogin = useCallback(
    async (serverName: string) => {
      if (loginStartingRef.current) return;
      loginStartingRef.current = true;
      try {
        const res = await client.request("mcp.login.start", { name: serverName });
        if (!mountedRef.current) return;
        setLoginSession({ server: serverName, ...res });
        if (res.authUrl) window.open(res.authUrl, "_blank", "noopener,noreferrer");
      } catch (reason) {
        if (mountedRef.current) toast.error(errorText(reason));
      } finally {
        loginStartingRef.current = false;
      }
    },
    [client],
  );

  const handleLogout = useCallback(
    async (serverName: string) => {
      try {
        await client.request("mcp.logout", { name: serverName });
        await fetchServers();
        void runProbe(true);
      } catch (reason) {
        toast.error(errorText(reason));
      }
    },
    [client, fetchServers, runProbe],
  );

  const handleRetry = useCallback(() => void runProbe(false), [runProbe]);

  const handleConnected = (preset: RemotePreset) => {
    setAdding(undefined);
    setQuery("");
    // Asked beside the sign-in: left before the end, its row says that it is still to do.
    void fetchServers().then(() => runProbe(true));
    if (preset.signsIn) void handleStartLogin(preset.name);
  };

  const handleSignedIn = useCallback(() => {
    void fetchServers().then(() => runProbe(true));
  }, [fetchServers, runProbe]);

  const confirmDelete = async () => {
    if (!deleting) return;
    const target = deleting;
    await client.request("mcp.delete", { name: target.name, layer: target.layer });
    setDeleting(undefined);
    await fetchServers();
    // The shared one it stood in for takes over.
    if (target.replacesShared) void runProbe(true);
  };

  const filtered = useMemo(() => {
    if (!servers) return [];
    const q = query.trim().toLowerCase();
    if (!q) return servers;
    return servers.filter((s) => [s.name, s.description, s.summary ?? ""].some((text) => text.toLowerCase().includes(q)));
  }, [servers, query]);

  const macApps = useMemo(() => {
    const q = query.trim().toLowerCase();
    return owner ? MAC_APPS.filter((id) => [id, t(`macApps.${id}`)].some((text) => text.toLowerCase().includes(q))) : [];
  }, [owner, query, t]);

  const hasServers = Boolean(servers && servers.length > 0);

  return (
    <>
      <SettingsPageHeader
        title={t("mcp.title")}
        description={t("mcp.sub")}
        action={
          hasServers ? (
            <>
              <DropdownMenu
                align="end"
                aria-label={t("mcp.title")}
                items={[
                  { label: t("mcp.probe"), icon: IconArrowRotateClockwise, disabled: probing, onSelect: () => void runProbe(false) },
                  { label: t("mcp.discover"), icon: IconMagnifyingGlass, onSelect: () => setDiscoverOpen(true) },
                ]}
                trigger={({ triggerProps }) => (
                  <Tooltip content={t("session.more")} side="bottom">
                    <IconButton icon={IconDotGrid1x3Horizontal} label={t("session.more")} title="" {...triggerProps} />
                  </Tooltip>
                )}
              />
              <Button size="sm" variant="primary" icon={<Icon icon={IconPlusLarge} />} onClick={() => setAdding("")}>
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
            aria-label={t("mcp.searchServers")}
            placeholder={t("mcp.searchServers")}
            prefix={<Icon icon={IconMagnifyingGlass} />}
            value={query}
            clearable
            onClear={() => setQuery("")}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      )}

      {owner && <MacAppsSection client={client} only={macApps} />}

      {probeErrors.map((text) => (
        <p key={text} role="status" {...stylex.props(settingsStyles.noteBox)}>
          {text}
        </p>
      ))}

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
              <Button size="sm" variant="secondary" icon={<Icon icon={IconMagnifyingGlass} />} onClick={() => setDiscoverOpen(true)}>
                {t("mcp.discover")}
              </Button>
              <Button size="sm" variant="primary" icon={<Icon icon={IconPlusLarge} />} onClick={() => setAdding("")}>
                {t("mcp.add")}
              </Button>
            </span>
          }
        />
      ) : filtered.length === 0 ? (
        macApps.length === 0 && (
          <EmptyState
            bare
            icon={IconPlugin1}
            title={t("mcp.noMatch", { query: query.trim() })}
            xstyle={settingsStyles.empty}
            action={
              <Button size="sm" variant="secondary" icon={<Icon icon={IconPlusLarge} />} onClick={() => setAdding(query.trim())}>
                {t("mcp.add")}
              </Button>
            }
          />
        )
      ) : (
        mcpGroups(filtered, hasOthers).map((group, index) => (
          <section key={group.key} aria-label={group.key === "all" ? t("settings.mcp") : t(group.key === "shared" ? "mcp.layerShared" : "mcp.layerPersonal")}>
            {group.key === "all" ? (
              macApps.length > 0 && <SettingsSectionHeader title={t("mcp.servicesSection")} />
            ) : (
              <SettingsSectionHeader
                first={index === 0 && macApps.length === 0}
                title={t(group.key === "shared" ? "mcp.layerShared" : "mcp.layerPersonal")}
                description={t(group.key === "personal" ? "mcp.personalSub" : owner ? "mcp.sharedSubOwner" : "mcp.sharedSub")}
              />
            )}
            <div {...stylex.props(settingsStyles.card, group.key === "all" && macApps.length === 0 && mcpStyles.list)}>
              {group.items.map((item, index) => (
                <McpServerCard
                  key={item.name}
                  item={item}
                  probe={probes[item.name]}
                  probing={probing}
                  divided={index > 0}
                  readOnly={item.layer === "shared" && !owner}
                  elsewhere={isLocal ? undefined : host}
                  onEdit={handleEdit}
                  onRetry={handleRetry}
                  onDelete={handleDelete}
                  onToggleEnabled={handleToggleEnabled}
                  onChangeScopes={handleChangeScopes}
                  onSwitchTools={handleSwitchTools}
                  onStartLogin={handleStartLogin}
                  onLogout={handleLogout}
                />
              ))}
            </div>
          </section>
        ))
      )}

      {adding !== undefined && servers && (
        <McpAddDialog
          client={client}
          servers={servers}
          initialText={adding}
          onClose={() => setAdding(undefined)}
          onManual={() => {
            setAdding(undefined);
            setEditorState({});
          }}
          onConnected={handleConnected}
          onImported={() => {
            setAdding(undefined);
            setQuery("");
            void fetchServers().then(() => runProbe(true));
          }}
        />
      )}

      {editorState && (
        <McpEditorDialog
          client={client}
          editing={editorState.editing}
          fix={editorState.fix}
          onClose={() => setEditorState(undefined)}
          onSaved={(enabled) => {
            setEditorState(undefined);
            void fetchServers().then(() => {
              if (enabled) void runProbe(true);
            });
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
        description={deleting && deleteText(t, deleting, hasOthers)}
        cancelLabel={t("common.cancel")}
        confirmLabel={t("mcp.delete")}
        danger
        onConfirm={confirmDelete}
      />
    </>
  );
}
