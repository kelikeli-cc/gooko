// Settings -> Secrets: manages saved secrets (sealed on the server, src/vault) and active per-conversation temporary secrets.

import * as stylex from "@stylexjs/stylex";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { AlertDialog } from "@/components/ui/Dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { IconButton } from "@/components/ui/IconButton";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconKey1, IconMagnifyingGlass, IconPencil, IconPlusLarge, IconTrashCan } from "@/icons/central";
import { colors, typography } from "@/theme/tokens.stylex";
import { type GookoClient, type PermanentSecretInfo, type SecretsSnapshot, type TemporarySecretInfo, useClient } from "../client.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { ago } from "../time.ts";
import { SecretInjectDialog } from "./conversation/SecretInjectDialog.tsx";
import { errorText, settingsKeys } from "./settings/queries.ts";
import { SettingsPageHeader, SettingsSectionHeader } from "./settings/SettingsHeader.tsx";
import { CardSkeleton } from "./settings/SettingsSkeletons.tsx";
import { settingsStyles } from "./settings/settings.styles.ts";

export function SecretsSettingsView({ client }: { client: GookoClient }) {
  const t = useT();
  // Names and labels only (never a value), kept for the next visit.
  const queryClient = useQueryClient();
  const secretsQuery = useQuery({ queryKey: settingsKeys.secrets, queryFn: () => client.listSecrets() });
  const snapshot = secretsQuery.data;
  const loading = secretsQuery.isFetching;
  const error = secretsQuery.isError ? errorText(secretsQuery.error) : undefined;
  // Every change answers with the whole list.
  const setSnapshot = useCallback(
    (next: SecretsSnapshot) => {
      queryClient.setQueryData(settingsKeys.secrets, next);
      void queryClient.cancelQueries({ queryKey: settingsKeys.secrets });
    },
    [queryClient],
  );
  const [query, setQuery] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ open: boolean; name?: string; label?: string; lockName?: boolean }>({ open: false });
  // The secret stays while the dialog closes, so its title does not change on the way out.
  const [pendingDelete, setPendingDelete] = useState<PermanentSecretInfo | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  // Counted when the dialog opens: clearing empties the list while the dialog closes.
  const [clearCount, setClearCount] = useState(0);

  const load = () => void secretsQuery.refetch();
  // Projects whose sessions may use a secret, by title (a removed one's id as it is).
  const projects = useClient(client, () => client.projects);
  const projectTitle = (id: string) => projects.find((p) => p.id === id)?.title ?? id;

  const handleRevokeTemp = async (item: TemporarySecretInfo) => {
    const key = `temp:${item.conversationId}:${item.name}`;
    setBusyKey(key);
    try {
      const res = await client.deleteSecret(item.name, "temporary", item.conversationId);
      setSnapshot(res.snapshot);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleClearAllTemp = async () => {
    setBusyKey("clear-all");
    try {
      const res = await client.revokeConversationSecrets(undefined, undefined, "temporary");
      setSnapshot(res.snapshot);
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeletePermanent = async () => {
    if (!pendingDelete) return;
    const target = pendingDelete;
    setBusyKey(`perm:${target.name}`);
    try {
      const res = await client.deleteSecret(target.name, "permanent");
      setSnapshot(res.snapshot);
      setDeleteOpen(false);
    } finally {
      setBusyKey(null);
    }
  };

  const temporary = snapshot?.temporary ?? [];
  const permanent = snapshot?.permanent ?? [];
  const hasAny = temporary.length > 0 || permanent.length > 0;

  useEffect(() => {
    if (permanent.length < 6 && query) setQuery("");
  }, [permanent.length, query]);

  const filteredPermanent = useMemo(() => {
    if (permanent.length < 6) return permanent;
    const q = query.trim().toLowerCase();
    if (!q) return permanent;
    return permanent.filter((item) => item.name.toLowerCase().includes(q) || (item.label ?? "").toLowerCase().includes(q));
  }, [permanent, query]);

  return (
    <>
      <SettingsPageHeader
        title={t("settings.secrets")}
        description={t("secrets.settingsDesc")}
        action={
          hasAny ? (
            <Button size="sm" variant="primary" icon={<Icon icon={IconPlusLarge} size={14} />} onClick={() => setEditor({ open: true })}>
              {t("secrets.addButton")}
            </Button>
          ) : undefined
        }
      />

      {loading && !snapshot ? (
        <CardSkeleton rows={2} variant="list" label={t("chat.loading")} xstyle={styles.listGap} />
      ) : error && !snapshot ? (
        <section {...stylex.props(settingsStyles.card, styles.listGap)}>
          <div {...stylex.props(settingsStyles.row)}>
            <span {...stylex.props(settingsStyles.label)}>
              <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.loadFailed")}</b>
              <small {...stylex.props(settingsStyles.labelDesc, settingsStyles.errorText)}>{error}</small>
            </span>
            <Button size="sm" variant="secondary" onClick={load}>
              {t("settings.retry")}
            </Button>
          </div>
        </section>
      ) : !hasAny ? (
        <EmptyState
          icon={IconKey1}
          title={t("secrets.emptyTitle")}
          xstyle={settingsStyles.empty}
          action={
            <Button size="sm" variant="primary" icon={<Icon icon={IconPlusLarge} size={14} />} onClick={() => setEditor({ open: true })}>
              {t("secrets.addButton")}
            </Button>
          }
        />
      ) : (
        <>
          {temporary.length > 0 && (
            <>
              <SettingsSectionHeader
                title={t("secrets.tempSection")}
                first
                action={
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={busyKey === "clear-all"}
                    onClick={() => {
                      setClearCount(temporary.length);
                      setConfirmClearAll(true);
                    }}
                  >
                    {t("secrets.clearAllTemp")}
                  </Button>
                }
              />
              <section {...stylex.props(settingsStyles.card)} aria-label={t("secrets.tempSection")}>
                {temporary.map((item, index) => {
                  const rowKey = `temp:${item.conversationId}:${item.name}`;
                  return (
                    <div key={rowKey} {...stylex.props(settingsStyles.row, index > 0 && settingsStyles.rowDivider)}>
                      <span {...stylex.props(settingsStyles.rowMain)}>
                        <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
                          <Icon icon={IconKey1} size={15} />
                        </span>
                        <span {...stylex.props(settingsStyles.label)}>
                          <b {...stylex.props(settingsStyles.labelTitle)}>
                            <code {...stylex.props(styles.codeName)}>{item.name}</code>
                            <StatusText dot={false}>{item.scope === "hour" ? t("secrets.scopeHour") : t("secrets.scopeSession")}</StatusText>
                          </b>
                          <small {...stylex.props(settingsStyles.labelDesc)}>
                            {item.conversationTitle || item.conversationId}
                            {item.label ? ` · ${item.label}` : ""}
                            {` · ${ago(item.createdAt)}`}
                          </small>
                        </span>
                      </span>
                      <span {...stylex.props(settingsStyles.control)}>
                        <Button size="sm" variant="ghost" loading={busyKey === rowKey} onClick={() => void handleRevokeTemp(item)}>
                          {t("secrets.revoke")}
                        </Button>
                      </span>
                    </div>
                  );
                })}
              </section>
            </>
          )}

          {permanent.length > 0 && (
            <>
              <SettingsSectionHeader title={t("secrets.permSection")} first={temporary.length === 0} />
              {permanent.length >= 6 && (
                <div {...stylex.props(settingsStyles.barHeader)}>
                  <TextField
                    xstyle={settingsStyles.search}
                    size="sm"
                    aria-label={t("secrets.searchPlaceholder")}
                    placeholder={t("secrets.searchPlaceholder")}
                    prefix={<Icon icon={IconMagnifyingGlass} size={14} />}
                    value={query}
                    clearable
                    onClear={() => setQuery("")}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </div>
              )}
              {filteredPermanent.length === 0 ? (
                <EmptyState bare icon={IconKey1} title={t("secrets.noMatch", { query })} xstyle={settingsStyles.empty} />
              ) : (
                <section {...stylex.props(settingsStyles.card)} aria-label={t("secrets.permSection")}>
                  {filteredPermanent.map((item, index) => (
                    <div key={item.name} {...stylex.props(settingsStyles.row, index > 0 && settingsStyles.rowDivider)}>
                      <span {...stylex.props(settingsStyles.rowMain)}>
                        <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
                          <Icon icon={IconKey1} size={15} />
                        </span>
                        <span {...stylex.props(settingsStyles.label)}>
                          <b {...stylex.props(settingsStyles.labelTitle)}>
                            <code {...stylex.props(styles.codeName)}>{item.name}</code>
                            {item.label && <span {...stylex.props(styles.itemLabel)}>{item.label}</span>}
                          </b>
                          <small {...stylex.props(settingsStyles.labelDesc)}>
                            {t("secrets.updatedAt", { time: ago(item.updatedAt) })}
                            {item.lastUsedAt ? ` · ${t("secrets.lastUsedAt", { time: ago(item.lastUsedAt) })}` : ""}
                            {item.projects?.length ? ` · ${t("secrets.inProjects", { names: item.projects.map(projectTitle).join(", ") })}` : ""}
                          </small>
                        </span>
                      </span>
                      <span {...stylex.props(settingsStyles.control)}>
                        <Tooltip content={t("secrets.updateValue")} side="bottom">
                          <IconButton
                            icon={IconPencil}
                            size="sm"
                            label={t("secrets.updateValue")}
                            title=""
                            onClick={() => setEditor({ open: true, name: item.name, label: item.label, lockName: true })}
                          />
                        </Tooltip>
                        <Tooltip content={t("secrets.delete")} side="bottom">
                          <IconButton
                            icon={IconTrashCan}
                            size="sm"
                            label={t("secrets.delete")}
                            title=""
                            onClick={() => {
                              setPendingDelete(item);
                              setDeleteOpen(true);
                            }}
                          />
                        </Tooltip>
                      </span>
                    </div>
                  ))}
                </section>
              )}
            </>
          )}
        </>
      )}

      <SecretInjectDialog
        open={editor.open}
        onOpenChange={(open) => setEditor((prev) => ({ ...prev, open }))}
        client={client}
        initialName={editor.name}
        initialLabel={editor.label}
        lockName={editor.lockName}
        onSaved={(snap) => setSnapshot(snap)}
      />

      <AlertDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t("secrets.deleteConfirmTitle", { name: pendingDelete?.name ?? "" })}
        description={t("secrets.deleteConfirmDesc")}
        confirmLabel={t("secrets.delete")}
        cancelLabel={t("common.cancel")}
        danger
        onConfirm={handleDeletePermanent}
      />
      <AlertDialog
        open={confirmClearAll}
        onOpenChange={setConfirmClearAll}
        title={t("secrets.clearAllTempTitle", { count: clearCount })}
        description={t("secrets.clearAllTempDesc")}
        confirmLabel={t("secrets.clearAllTemp")}
        cancelLabel={t("common.cancel")}
        danger
        onConfirm={handleClearAllTemp}
      />
    </>
  );
}

const styles = stylex.create({
  listGap: {
    marginTop: 16,
  },
  codeName: {
    fontFamily: typography.mono,
    fontSize: 12.5,
    fontWeight: 500,
    color: colors.strong,
  },
  itemLabel: {
    fontSize: 12.5,
    fontWeight: 400,
    color: colors.text,
  },
});
