// The HTTP proxy rows in Settings → Computer & devices → Host: what model requests go through, where that comes from, and
// (for the owner) changing it with a connection test first; and, folded under Advanced, whether Gooko's own requests
// take it too. A changed address applies from each conversation's next turn.

import * as stylex from "@stylexjs/stylex";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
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
  disabled?: boolean;
  snapshot: SettingsSnapshot | null;
  applySnapshot: (next: SettingsSnapshot) => void;
  enqueuePatch: (task: () => Promise<boolean>) => Promise<boolean>;
  showToast: (text: string) => void;
}

export function ProxySettingRow({ client, owner, disabled = false, snapshot, applySnapshot, enqueuePatch, showToast }: ProxySettingRowProps) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"save" | "check" | null>(null);
  const [results, setResults] = useState<ProxyCheckResult[] | null>(null);
  const mountedRef = useRef(true);
  const checkSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const source = snapshot?.httpProxySource ?? "unset";
  const fromEnv = source === "env";
  const current = snapshot?.httpProxy;

  const start = () => {
    checkSeqRef.current += 1;
    setValue(source === "settings" ? (current ?? "") : "");
    setError("");
    setResults(null);
    setEditing(true);
  };

  const cancel = () => {
    checkSeqRef.current += 1;
    setEditing(false);
    setError("");
    setResults(null);
  };

  const check = async () => {
    const seq = ++checkSeqRef.current;
    setBusy("check");
    setError("");
    try {
      const res = await client.request<{ results: ProxyCheckResult[] }>("check_proxy", { httpProxy: editing ? value : undefined });
      if (mountedRef.current && seq === checkSeqRef.current) setResults(res.results);
    } catch (reason) {
      if (mountedRef.current && seq === checkSeqRef.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (mountedRef.current && seq === checkSeqRef.current) setBusy(null);
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    checkSeqRef.current += 1;
    setBusy("save");
    setError("");
    try {
      await enqueuePatch(async () => {
        try {
          const next = await client.request<SettingsSnapshot>("save_settings", { httpProxy: value.trim() });
          applySnapshot(next);
          if (!mountedRef.current) return true;
          setEditing(false);
          setResults(null);
          showToast(t("settings.httpProxySaved"));
          return true;
        } catch (reason) {
          if (mountedRef.current) setError(reason instanceof Error ? reason.message : String(reason));
          return false;
        }
      });
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const hint = fromEnv ? t("settings.httpProxyFromEnv") : owner ? t("settings.httpProxyHint") : t("settings.httpProxyHintMember");

  return (
    <>
      <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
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
            <Button size="sm" variant="secondary" disabled={disabled || busy !== null} onClick={start}>
              {t("settings.httpProxyChange")}
            </Button>
          )}
          {/* An address set here is tested in its form. */}
          {owner && fromEnv && (
            <Button size="sm" variant="secondary" loading={busy === "check"} disabled={disabled || busy !== null} onClick={() => void check()}>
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
              cancel();
            }
          }}
        >
          <TextField
            xstyle={[settingsStyles.field, settingsStyles.fieldGrow]}
            aria-label={t("settings.httpProxy")}
            placeholder={t("settings.httpProxyPlaceholder")}
            value={value}
            error={error || undefined}
            inputXstyle={sharedStyles.mono}
            autoFocus
            spellCheck={false}
            onChange={(e) => {
              checkSeqRef.current += 1;
              setValue(e.target.value);
              setError("");
              setResults(null);
            }}
          />
          <span {...stylex.props(settingsStyles.control)}>
            <Button size="md" variant="secondary" type="button" disabled={busy !== null} onClick={cancel}>
              {t("common.cancel")}
            </Button>
            <Button size="md" variant="secondary" type="button" loading={busy === "check"} disabled={disabled || busy === "save"} onClick={() => void check()}>
              {t("settings.httpProxyCheck")}
            </Button>
            <Button size="md" type="submit" loading={busy === "save"} disabled={disabled || busy === "check"}>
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
          <small {...stylex.props(settingsStyles.labelDesc, settingsStyles.facts)}>
            {results.map((r) => {
              const text = proxyCheckText(t, r);
              return <span key={text}>{text}</span>;
            })}
          </small>
        </div>
      )}
    </>
  );
}

/** Whether the server's own requests (git, updates, push) take the proxy too: the owner's to choose, also while GOOKO_HTTP_PROXY decides the address. */
type ProxyScope = "conversations" | "all";

export function ProxyScopeRow({
  client,
  disabled = false,
  snapshot,
  applySnapshot,
  enqueuePatch,
  showToast,
  divided,
}: Omit<ProxySettingRowProps, "owner"> & { divided?: boolean }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mountedRef = useRef(true);
  const scope: ProxyScope = snapshot?.settings.httpProxyScope === "all" ? "all" : "conversations";

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const setScope = async (next: ProxyScope) => {
    if (next === scope) return;
    setBusy(true);
    setError("");
    try {
      await enqueuePatch(async () => {
        try {
          const updated = await client.request<SettingsSnapshot>("save_settings", { httpProxyScope: next });
          applySnapshot(updated);
          if (mountedRef.current) showToast(t("settings.saved"));
          return true;
        } catch (reason) {
          if (mountedRef.current) setError(reason instanceof Error ? reason.message : String(reason));
          return false;
        }
      });
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  return (
    <>
      <div {...stylex.props(settingsStyles.row, divided && settingsStyles.rowDivider)}>
        <span {...stylex.props(settingsStyles.label)}>
          <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.httpProxyScopeTitle")}</b>
          <small {...stylex.props(settingsStyles.labelDesc)}>
            {scope === "all" ? t("settings.httpProxyScopeAllDesc") : t("settings.httpProxyScopeConversationsDesc")}
          </small>
        </span>
        <span {...stylex.props(settingsStyles.control)}>
          <SegmentedControl<ProxyScope>
            size="sm"
            aria-label={t("settings.httpProxyScopeTitle")}
            value={scope}
            disabled={disabled || busy}
            options={[
              { value: "conversations", label: t("settings.httpProxyScopeConversations") },
              { value: "all", label: t("settings.httpProxyScopeAll") },
            ]}
            onChange={(next) => void setScope(next)}
          />
        </span>
      </div>
      {error && (
        <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
          <small {...stylex.props(settingsStyles.errorText)}>{error}</small>
        </div>
      )}
    </>
  );
}
