// The HTTP proxy rows in Settings → General → Host: what model requests go through, where that comes from, and (for the
// owner) changing it with a connection test first; and, folded under Advanced, whether Gooko's own requests take it too.
// A changed address applies from each conversation's next turn.

import * as stylex from "@stylexjs/stylex";
import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { TextField } from "@/components/ui/TextField";
import { sharedStyles } from "@/theme/shared.styles";
import type { GookoClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { proxyCheckText } from "./proxyCheckText.ts";
import { settingsStyles } from "./settings.styles.ts";
import type { ProxyCheckResult, SettingsSnapshot } from "./types.ts";

export interface ProxySettingRowProps {
  client: GookoClient;
  owner: boolean;
  snapshot: SettingsSnapshot | null;
  applySnapshot: (next: SettingsSnapshot) => void;
  showToast: (text: string) => void;
  /** The first row of its card: no divider above it. */
  first?: boolean;
}

export function ProxySettingRow({ client, owner, snapshot, applySnapshot, showToast, first }: ProxySettingRowProps) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"save" | "check" | null>(null);
  const [results, setResults] = useState<ProxyCheckResult[] | null>(null);

  const source = snapshot?.httpProxySource ?? "unset";
  const fromEnv = source === "env";
  const current = snapshot?.httpProxy;

  const start = () => {
    setValue(source === "settings" ? (current ?? "") : "");
    setError("");
    setResults(null);
    setEditing(true);
  };

  const check = async () => {
    setBusy("check");
    setError("");
    try {
      const res = await client.request<{ results: ProxyCheckResult[] }>("check_proxy", { httpProxy: editing ? value : undefined });
      setResults(res.results);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(null);
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy("save");
    setError("");
    try {
      applySnapshot(await client.request<SettingsSnapshot>("save_settings", { httpProxy: value.trim() }));
      setEditing(false);
      setResults(null);
      showToast(t("settings.httpProxySaved"));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(null);
    }
  };

  const hint = fromEnv ? t("settings.httpProxyFromEnv") : owner ? t("settings.httpProxyHint") : t("settings.httpProxyByOwner");

  return (
    <>
      <div {...stylex.props(settingsStyles.row, !first && settingsStyles.rowDivider)}>
        <span {...stylex.props(settingsStyles.label)}>
          <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.httpProxy")}</b>
          <small {...stylex.props(settingsStyles.labelDesc)}>{hint}</small>
        </span>
        <span {...stylex.props(settingsStyles.control)}>
          {current ? (
            <span {...stylex.props(settingsStyles.monoVal)}>{current}</span>
          ) : (
            <span {...stylex.props(settingsStyles.mutedVal)}>{t("settings.httpProxyDirect")}</span>
          )}
          {owner && !fromEnv && !editing && (
            <Button size="sm" variant="secondary" onClick={start}>
              {t("settings.httpProxyChange")}
            </Button>
          )}
          {owner && !editing && (
            <Button size="sm" variant="secondary" loading={busy === "check"} onClick={() => void check()}>
              {t("settings.httpProxyCheck")}
            </Button>
          )}
        </span>
      </div>
      {editing && (
        <form
          {...stylex.props(settingsStyles.row, settingsStyles.rowDivider, settingsStyles.rootForm)}
          onSubmit={(e) => void save(e)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && busy === null) {
              e.preventDefault();
              setEditing(false);
            }
          }}
        >
          <TextField
            size="sm"
            xstyle={[settingsStyles.field, settingsStyles.fieldGrow]}
            aria-label={t("settings.httpProxy")}
            placeholder={t("settings.httpProxyPlaceholder")}
            value={value}
            error={error || undefined}
            inputXstyle={sharedStyles.mono}
            autoFocus
            spellCheck={false}
            onChange={(e) => {
              setValue(e.target.value);
              setError("");
              setResults(null);
            }}
          />
          <span {...stylex.props(settingsStyles.control)}>
            <Button size="md" variant="secondary" type="button" disabled={busy !== null} onClick={() => setEditing(false)}>
              {t("common.cancel")}
            </Button>
            <Button size="md" variant="secondary" type="button" loading={busy === "check"} disabled={busy === "save"} onClick={() => void check()}>
              {t("settings.httpProxyCheck")}
            </Button>
            <Button size="md" type="submit" loading={busy === "save"} disabled={busy === "check"}>
              {t("settings.save")}
            </Button>
          </span>
        </form>
      )}
      {!editing && error && (
        <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
          <small {...stylex.props(settingsStyles.errorText)}>{error}</small>
        </div>
      )}
      {results && (
        <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
          <small {...stylex.props(settingsStyles.labelDesc)}>{results.map((r) => proxyCheckText(t, r)).join(" · ")}</small>
        </div>
      )}
    </>
  );
}

/** Whether the server's own requests (git, updates, push) take the proxy too: the owner's to choose, also while GOOKO_HTTP_PROXY decides the address. */
export function ProxyScopeRow({ client, snapshot, applySnapshot, showToast }: Omit<ProxySettingRowProps, "owner" | "first">) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const everything = snapshot?.settings.httpProxyScope === "all";

  const setEverything = async (next: boolean) => {
    setBusy(true);
    setError("");
    try {
      applySnapshot(await client.request<SettingsSnapshot>("save_settings", { httpProxyScope: next ? "all" : "conversations" }));
      showToast(t("settings.saved"));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div {...stylex.props(settingsStyles.row)}>
        <span {...stylex.props(settingsStyles.label)}>
          <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.httpProxyAll")}</b>
          <small {...stylex.props(settingsStyles.labelDesc)}>{t("settings.httpProxyAllHint")}</small>
        </span>
        <Switch aria-label={t("settings.httpProxyAll")} checked={everything} disabled={busy} onCheckedChange={(next) => void setEverything(next)} />
      </div>
      {error && (
        <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
          <small {...stylex.props(settingsStyles.errorText)}>{error}</small>
        </div>
      )}
    </>
  );
}
