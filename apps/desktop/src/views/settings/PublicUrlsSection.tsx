// Settings → Computer & devices → Advanced: the extra addresses pairing links carry (a tunnel, a domain). The owner's setup.
import * as stylex from "@stylexjs/stylex";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { TextField } from "@/components/ui/TextField";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconChainLink1, IconCrossMedium, IconPlusLarge } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import type { GookoClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { SettingsSectionHeader } from "./SettingsHeader.tsx";
import { CardSkeleton } from "./SettingsSkeletons.tsx";
import { settingsStyles } from "./settings.styles.ts";
import type { SettingsSnapshot } from "./types.ts";
import type { SettingsSnapshotController } from "./useSettingsSnapshot.ts";

export function PublicUrlsSection({ client, controller, loadError }: { client: GookoClient; controller: SettingsSnapshotController; loadError: ReactNode }) {
  const t = useT();
  const { snapshotRef, loading, applySnapshot, enqueuePatch, patchServer } = controller;
  const settings = controller.snapshot?.settings;
  const [adding, setAdding] = useState(false);
  const [addingBusy, setAddingBusy] = useState(false);
  const [newUrl, setNewUrl] = useState("");
  const [urlError, setUrlError] = useState("");
  const [removingUrl, setRemovingUrl] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const cancel = () => {
    setAdding(false);
    setNewUrl("");
    setUrlError("");
  };

  const addUrl = async (e: FormEvent) => {
    e.preventDefault();
    if (addingBusy || !snapshotRef.current?.settings) return;
    const trimmed = newUrl.trim();
    if (!trimmed) return;
    setUrlError("");
    setAddingBusy(true);
    try {
      await enqueuePatch(async () => {
        const cur = snapshotRef.current?.settings;
        if (!cur) return false;
        try {
          const next = await client.request<SettingsSnapshot>("save_settings", {
            publicUrls: [...(cur.publicUrls ?? []), trimmed],
          });
          applySnapshot(next);
          if (!mountedRef.current) return true;
          setNewUrl("");
          setAdding(false);
          return true;
        } catch (reason) {
          if (mountedRef.current) setUrlError(reason instanceof Error ? reason.message : String(reason));
          return false;
        }
      });
    } finally {
      if (mountedRef.current) setAddingBusy(false);
    }
  };

  const removeUrl = async (target: string) => {
    if (removingUrl) return;
    setRemovingUrl(target);
    try {
      await enqueuePatch(async () => {
        const cur = snapshotRef.current?.settings;
        if (!cur) return false;
        return patchServer({ publicUrls: (cur.publicUrls ?? []).filter((u) => u !== target) });
      });
    } finally {
      if (mountedRef.current) setRemovingUrl(null);
    }
  };

  const publicUrls = settings?.publicUrls ?? [];
  const addButton = (
    <Button size="sm" variant="secondary" icon={<Icon icon={IconPlusLarge} size={14} />} onClick={() => setAdding(true)}>
      {t("devices.addPublicUrl")}
    </Button>
  );

  return (
    <>
      <SettingsSectionHeader title={t("devices.publicUrlsSection")} description={t("devices.publicUrlsSub")} />
      {loading ? (
        <CardSkeleton rows={1} label={t("chat.loading")} />
      ) : settings ? (
        <section {...stylex.props(settingsStyles.card)} aria-label={t("devices.publicUrlsSection")}>
          {publicUrls.length === 0 && !adding ? (
            <div {...stylex.props(settingsStyles.row)}>
              <span {...stylex.props(settingsStyles.mutedVal)}>{t("devices.publicUrlsEmpty")}</span>
              {addButton}
            </div>
          ) : (
            <>
              {publicUrls.map((url, i) => (
                <div key={url} {...stylex.props(settingsStyles.row, i > 0 && settingsStyles.rowDivider)}>
                  <span {...stylex.props(settingsStyles.rowMain)}>
                    <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
                      <Icon icon={IconChainLink1} size={14} />
                    </span>
                    <span {...stylex.props(settingsStyles.monoVal)}>{url}</span>
                  </span>
                  <Tooltip content={t("devices.removePublicUrl", { url })}>
                    <IconButton
                      icon={IconCrossMedium}
                      size="sm"
                      label={t("devices.removePublicUrl", { url })}
                      title=""
                      disabled={removingUrl === url}
                      onClick={() => void removeUrl(url)}
                    />
                  </Tooltip>
                </div>
              ))}
              {!adding ? (
                <div {...stylex.props(settingsStyles.row, publicUrls.length > 0 && settingsStyles.rowDivider)}>{addButton}</div>
              ) : (
                <form
                  {...stylex.props(settingsStyles.row, publicUrls.length > 0 && settingsStyles.rowDivider, settingsStyles.rootForm)}
                  onSubmit={(e) => void addUrl(e)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && !addingBusy) {
                      e.preventDefault();
                      cancel();
                    }
                  }}
                >
                  <TextField
                    size="sm"
                    xstyle={[settingsStyles.field, settingsStyles.fieldGrow]}
                    aria-label={t("devices.addPublicUrl")}
                    placeholder={t("devices.publicUrlPlaceholder")}
                    value={newUrl}
                    error={urlError || undefined}
                    inputXstyle={sharedStyles.mono}
                    autoFocus
                    spellCheck={false}
                    onChange={(e) => {
                      setNewUrl(e.target.value);
                      setUrlError("");
                    }}
                  />
                  <span {...stylex.props(settingsStyles.control)}>
                    <Button size="md" variant="secondary" type="button" disabled={addingBusy} onClick={cancel}>
                      {t("common.cancel")}
                    </Button>
                    <Button size="md" type="submit" loading={addingBusy} disabled={!newUrl.trim()}>
                      {t("devices.addPublicUrlConfirm")}
                    </Button>
                  </span>
                </form>
              )}
            </>
          )}
        </section>
      ) : (
        loadError
      )}
    </>
  );
}
