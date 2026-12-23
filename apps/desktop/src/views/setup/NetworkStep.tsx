// First-run setup's network step, shown only where a proxy may be needed (src/setup/status.ts). A proxy this Mac
// already uses is offered as one yes-or-no question; everything else is in the form.

import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Switch } from "@/components/ui/Switch";
import { TextField } from "@/components/ui/TextField";
import { IconExclamationTriangle, IconGlobe2 } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import type { SetupStatus } from "../../../../../src/setup/types.ts";
import type { GookoClient } from "../../client.ts";
import { type PlainMessageKey, useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { styles } from "../Onboarding.styles.ts";
import { OnboardingHead } from "../onboarding/OnboardingShell.tsx";
import { proxyCheckText } from "../settings/proxyCheckText.ts";
import { errorText } from "../settings/queries.ts";
import type { ProxyCheckResult } from "../settings/types.ts";
import { setupStyles as local } from "./FirstRunSetup.styles.ts";

export function NetworkStep({
  client,
  status,
  why,
  onDone,
  onBack,
}: {
  client: GookoClient;
  status: SetupStatus;
  /** Why the step is here, under its title. */
  why: PlainMessageKey;
  onDone: () => Promise<unknown>;
  onBack?: () => void;
}) {
  const t = useT();
  const envLocked = status.network.source === "env";
  const [mode, setMode] = useState<"direct" | "proxy">(status.network.proxy ? "proxy" : "direct");
  const [proxy, setProxy] = useState(status.network.proxy ?? "");
  const [detected, setDetected] = useState(false);
  // A proxy found on this Mac is one question; the form is for who wants another address or the wider scope.
  const [manual, setManual] = useState(false);
  // Conversations always take the proxy; whether Gooko's own requests do is the owner's choice.
  const [everything, setEverything] = useState(status.network.everything === true);
  const [busy, setBusy] = useState<"check" | "save" | "direct" | null>(null);
  const [results, setResults] = useState<ProxyCheckResult[] | null>(null);
  const [error, setError] = useState("");
  const userTouchedRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    // This Mac's own proxy (only when the app runs on the host it sets up, and no proxy is configured yet).
    if (!client.isLocal || status.network.proxy || envLocked) return;
    let active = true;
    void client
      .systemProxy()
      .then((found) => {
        if (!active || !found || userTouchedRef.current) return;
        setProxy((current) => current || found);
        setMode("proxy");
        setDetected(true);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [client, status.network.proxy, envLocked]);

  const value = mode === "proxy" ? proxy.trim() : "";
  const scope = everything ? "all" : "conversations";
  const check = async () => {
    setBusy("check");
    setError("");
    try {
      const answer = await client.request<{ results: ProxyCheckResult[] }>("check_proxy", { httpProxy: value, httpProxyScope: scope });
      if (mountedRef.current) setResults(answer.results);
    } catch (err) {
      if (mountedRef.current) setError(errorText(err));
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };
  const save = async (httpProxy = value) => {
    setBusy(httpProxy ? "save" : "direct");
    setError("");
    try {
      if (!envLocked) {
        await client.request("save_settings", { httpProxy, ...(httpProxy ? { httpProxyScope: scope } : {}) });
      }
      if (onBack) onBack();
      else await onDone();
    } catch (err) {
      if (mountedRef.current) setError(errorText(err));
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const failure = error && (
    <div {...stylex.props(styles.alert)} role="alert">
      <Icon icon={IconExclamationTriangle} size={15} className={stylex.props(styles.alertIcon).className} />
      <span>{error}</span>
    </div>
  );

  if (detected && !manual) {
    return (
      <>
        <OnboardingHead title={t("setup.networkFoundTitle")} subtitle={t("setup.networkFoundDesc")} />
        <div {...stylex.props(styles.pane)}>
          <div {...stylex.props(local.found)}>
            <Icon icon={IconGlobe2} size={16} className={stylex.props(local.foundIcon).className} />
            <code {...stylex.props(sharedStyles.mono, local.foundAddress)}>{proxy}</code>
            <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setManual(true)}>
              {t("setup.networkManual")}
            </Button>
          </div>
          {failure}
          <div {...stylex.props(styles.actions)}>
            <Button autoFocus xstyle={styles.cta} loading={busy === "save"} disabled={busy === "direct"} onClick={() => void save()}>
              {t("setup.networkUseFound")}
            </Button>
            <Button variant="ghost" xstyle={styles.cta} loading={busy === "direct"} disabled={busy === "save"} onClick={() => void save("")}>
              {t("setup.networkDirect")}
            </Button>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <OnboardingHead title={t("setup.networkTitle")} subtitle={t(why)} />
      <div {...stylex.props(styles.pane)}>
        <SegmentedControl
          aria-label={t("setup.networkTitle")}
          fullWidth
          disabled={envLocked}
          value={mode}
          onChange={(next) => {
            userTouchedRef.current = true;
            setMode(next);
            setResults(null);
            setError("");
          }}
          options={[
            { value: "direct", label: t("setup.networkDirect") },
            { value: "proxy", label: t("setup.networkProxy") },
          ]}
        />
        {mode === "proxy" && (
          <TextField
            aria-label={t("settings.httpProxy")}
            placeholder={t("setup.networkProxyPlaceholder")}
            value={proxy}
            disabled={envLocked}
            inputXstyle={sharedStyles.mono}
            spellCheck={false}
            autoFocus={!detected && !envLocked}
            onChange={(e) => {
              userTouchedRef.current = true;
              setProxy(e.target.value);
              setResults(null);
              setError("");
            }}
          />
        )}
        {mode === "proxy" && (
          <Switch
            size="sm"
            label={t("settings.httpProxyAll")}
            description={t("settings.httpProxyAllHint")}
            checked={everything}
            disabled={envLocked}
            onCheckedChange={(next) => {
              userTouchedRef.current = true;
              setEverything(next);
              setResults(null);
            }}
          />
        )}
        {results && (
          <div {...stylex.props(local.results)}>
            {results.map((r) => (
              <span key={r.url}>{proxyCheckText(t, r)}</span>
            ))}
          </div>
        )}
        {failure}
        <div {...stylex.props(styles.actions)}>
          <Button
            xstyle={styles.cta}
            loading={busy === "save" || busy === "direct"}
            disabled={busy === "check" || (!envLocked && mode === "proxy" && !value)}
            onClick={() => void save()}
          >
            {t("setup.continue")}
          </Button>
          <Button
            variant="ghost"
            xstyle={styles.cta}
            loading={busy === "check"}
            disabled={(busy !== null && busy !== "check") || (mode === "proxy" && !value)}
            onClick={() => void check()}
          >
            {t("settings.httpProxyCheck")}
          </Button>
        </div>
      </div>
    </>
  );
}
