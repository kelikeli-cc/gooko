// Dialog for scanning and importing MCP configs on the server host: no credential comes back, and the import seals
// them in the person's vault.

import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Dialog } from "@/components/ui/Dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { IconPlugin1 } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { type DiscoveredMcpServer, type GookoClient, type McpServerConfig, useClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { settingsStyles } from "../settings/settings.styles.ts";
import { mcpStyles } from "./mcp.styles.ts";

export function McpDiscoverDialog({ client, onClose, onImported }: { client: GookoClient; onClose: () => void; onImported: (count: number) => void }) {
  const t = useT();
  const isLocal = useClient(client, () => client.isLocal);
  const [discovering, setDiscovering] = useState(true);
  const [discoverError, setDiscoverError] = useState("");
  const [candidates, setCandidates] = useState<DiscoveredMcpServer[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState("");
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    setDiscoverError("");
    void client
      .request<{ candidates: DiscoveredMcpServer[] }>("discover_mcp")
      .then((res) => {
        if (!live) return;
        setCandidates(res.candidates);
        setSelectedIds(new Set(res.candidates.filter((c) => !c.unsupported && !c.alreadyConfigured).map((c) => c.id)));
      })
      .catch((reason) => {
        if (!live) return;
        const msg = reason instanceof Error ? reason.message : String(reason);
        setDiscoverError(msg);
      })
      .finally(() => {
        if (live) setDiscovering(false);
      });
    return () => {
      live = false;
    };
  }, [client]);

  const importDiscovered = async () => {
    if (selectedIds.size === 0 || importing) return;
    setImporting(true);
    setImportError("");
    try {
      const res = await client.request<{ imported: McpServerConfig[] }>("import_mcp", { ids: [...selectedIds] });
      if (mountedRef.current) onImported(res.imported.length);
    } catch (reason) {
      if (mountedRef.current) setImportError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (mountedRef.current) setImporting(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !importing && onClose()}
      title={isLocal ? t("mcp.discoverTitleLocal") : t("mcp.discoverTitleRemote")}
      description={isLocal ? t("mcp.discoverSubLocal") : t("mcp.discoverSubRemote")}
      size="lg"
      closeLabel={t("common.close")}
      error={importError}
      footer={
        <>
          <Button variant="secondary" disabled={importing} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" loading={importing} disabled={selectedIds.size === 0} onClick={() => void importDiscovered()}>
            {t("mcp.importAction", { count: selectedIds.size })}
          </Button>
        </>
      }
    >
      {discovering ? (
        <Loading label={t("chat.loading")} xstyle={sharedStyles.folderSkeleton}>
          <Skeleton width="100%" height={52} radius={8} />
          <Skeleton width="100%" height={52} radius={8} />
          <Skeleton width="100%" height={52} radius={8} />
        </Loading>
      ) : discoverError ? (
        <div {...stylex.props(styles.errorMsg, settingsStyles.errorText)}>{discoverError}</div>
      ) : candidates.length === 0 ? (
        <EmptyState bare icon={IconPlugin1} title={t("mcp.discoverEmpty")} text={t("mcp.discoverEmptyHint")} />
      ) : (
        <ScrollArea maxHeight={280} fade>
          <div {...stylex.props(mcpStyles.previewList)}>
            {candidates.map((c) => {
              const disabled = Boolean(c.unsupported);
              const checked = selectedIds.has(c.id);
              return (
                <Checkbox
                  key={c.id}
                  variant="card"
                  disabled={disabled}
                  checked={checked}
                  error={c.unsupported || undefined}
                  label={
                    <span {...stylex.props(styles.discoverHead)}>
                      <span {...stylex.props(sharedStyles.mono)}>{c.name}</span>
                      <StatusText dot={false}>
                        {c.source} · {c.transport.toUpperCase()}
                      </StatusText>
                      {c.alreadyConfigured && <Badge tone="warning">{t("mcp.alreadyAdded")}</Badge>}
                    </span>
                  }
                  description={
                    <>
                      <span {...stylex.props(sharedStyles.mono)}>{c.summary}</span>
                      {c.secretKeys.length > 0 && (
                        <small {...stylex.props(styles.secretKeys, mcpStyles.fieldHint)}>{t("mcp.importSecrets", { keys: c.secretKeys.join(", ") })}</small>
                      )}
                    </>
                  }
                  onCheckedChange={(on) => {
                    setSelectedIds((prev) => {
                      const next = new Set(prev);
                      if (on) next.add(c.id);
                      else next.delete(c.id);
                      return next;
                    });
                  }}
                />
              );
            })}
          </div>
        </ScrollArea>
      )}
    </Dialog>
  );
}

const styles = stylex.create({
  errorMsg: {
    fontSize: 12,
  },
  secretKeys: {
    display: "block",
  },
  discoverHead: {
    display: "inline-flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
  },
});
