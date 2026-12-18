// First-run setup for the owner of a new install (plan §6.4): the steps the server says are still due
// (src/setup/status.ts), one at a time, then the main conversation. Leaving halfway resumes where it stopped; an
// install that already works shows none. Command line tools → network → model sign-in → a test message; the network
// step comes only when the server has a reason to ask about a proxy (`status.network.reason`).

import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useRef, useState } from "react";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { Spinner } from "@/components/ui/Spinner";
import { Switch } from "@/components/ui/Switch";
import { TextField } from "@/components/ui/TextField";
import { IconExclamationTriangle } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { colors } from "@/theme/tokens.stylex";
import type { ModelTest } from "../../../../../src/model-auth/types.ts";
import type { NetworkReason, SetupStatus, SetupStep } from "../../../../../src/setup/types.ts";
import gookoAvatarUrl from "../../assets/gooko-avatar.svg";
import type { GookoClient } from "../../client.ts";
import { LanguageSelect } from "../../components/LanguageSelect.tsx";
import { type PlainMessageKey, useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { styles } from "../Onboarding.styles.ts";
import { ModelSignIns } from "../settings/ModelSignIns.tsx";
import { proxyCheckText } from "../settings/proxyCheckText.ts";
import type { ProxyCheckResult } from "../settings/types.ts";
import { STEP_ORDER, STEP_TITLES } from "./setupSteps.ts";

const local = stylex.create({
  wide: { maxWidth: 560 },
  note: { margin: 0, fontSize: 12, color: colors.muted, lineHeight: 1.45 },
  results: { display: "flex", flexDirection: "column", gap: 2, fontSize: 12 },
  progress: { fontSize: 11.5, color: colors.muted },
  // The steps as a quiet strip of hairline segments: the ones done in ink, the current one half-way.
  strip: { display: "flex", gap: 4, marginTop: -4 },
  segment: { flex: 1, height: 3, borderRadius: 2, backgroundColor: colors.line, transitionProperty: "background-color", transitionDuration: "150ms" },
  segmentDone: { backgroundColor: colors.ink },
  segmentCurrent: { backgroundColor: colors.muted },
  alertBody: { display: "flex", flexDirection: "column", gap: 4, minWidth: 0 },
  detail: { fontSize: 11.5, opacity: 0.85, overflowWrap: "anywhere" },
});

/** Why the network step is shown, in place of its general description. */
const NETWORK_REASONS: Record<NetworkReason, PlainMessageKey> = {
  env: "setup.networkWhyEnv",
  system: "setup.networkWhySystem",
  test: "setup.networkWhyTest",
};

/** A provider's error is often its JSON body: its `message` is the part worth reading. */
const providerMessage = (error: string) => /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(error)?.[1] ?? error;

const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

interface Props {
  client: GookoClient;
  status: SetupStatus;
  steps: readonly SetupStep[];
  onStatus: (next: SetupStatus) => void;
  /** Leaves setup for now (it comes back at the next start while steps are due). */
  onLater: () => void;
}

export function FirstRunSetup({ client, status, steps, onStatus, onLater }: Props) {
  const t = useT();
  // A failed test sends the owner back to sign in again or to the network.
  const [back, setBack] = useState<SetupStep | undefined>();
  const step = back ?? steps[0]!;
  // Counted among the steps due when setup opened (a later one can drop out on its own, e.g. the test after a sign-in).
  const [shown] = useState(() => STEP_ORDER.filter((s) => steps.includes(s)));
  const refresh = useCallback(async () => {
    const next = await client.request<SetupStatus>("setup_status");
    setBack(undefined);
    onStatus(next);
    return next;
  }, [client, onStatus]);

  return (
    <div {...stylex.props(styles.page)}>
      <div {...stylex.props(styles.langCorner)}>
        <LanguageSelect size="sm" xstyle={styles.langSelect} />
      </div>
      <div {...stylex.props(styles.card, step === "model" && local.wide)}>
        <div {...stylex.props(styles.head)}>
          <Avatar name="Gooko" seed="gooko" shape="square" size={40} src={gookoAvatarUrl} aria-hidden="true" />
          <div {...stylex.props(styles.titleGroup)}>
            {shown.length > 1 && shown.includes(step) && (
              <span {...stylex.props(local.progress)}>{t("setup.progress", { n: shown.indexOf(step) + 1, total: shown.length })}</span>
            )}
            <h1 {...stylex.props(styles.title)}>{t(STEP_TITLES[step])}</h1>
          </div>
        </div>
        {shown.length > 1 && shown.includes(step) && (
          <div {...stylex.props(local.strip)} aria-hidden="true">
            {shown.map((s, i) => {
              const at = shown.indexOf(step);
              return <span key={s} {...stylex.props(local.segment, i < at && local.segmentDone, i === at && local.segmentCurrent)} />;
            })}
          </div>
        )}
        {step === "git" && <GitStep client={client} status={status} onStatus={onStatus} />}
        {step === "network" && (
          <NetworkStep client={client} status={status} reason={status.network.reason ?? (back === "network" ? "test" : undefined)} onDone={refresh} />
        )}
        {step === "model" && <ModelStep client={client} status={status} onStatus={onStatus} onDone={refresh} />}
        {step === "test" && <TestStep client={client} status={status} onDone={refresh} onBack={setBack} onLater={onLater} />}
      </div>
    </div>
  );
}

function GitStep({ client, onStatus }: { client: GookoClient; status: SetupStatus; onStatus: (next: SetupStatus) => void }) {
  const t = useT();
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    // The system's installer runs on its own; the step passes once git answers.
    const timer = setInterval(() => {
      void client.request<SetupStatus>("setup_status").then(
        (next) => next.git && onStatus(next),
        () => undefined,
      );
    }, 5000);
    return () => clearInterval(timer);
  }, [client, onStatus, waiting]);
  const skip = async () => onStatus(await client.request<SetupStatus>("setup_skip", { step: "git" }));
  return (
    <div {...stylex.props(styles.pane)}>
      <p {...stylex.props(styles.desc)}>{t("setup.gitDesc")}</p>
      {waiting && (
        <div {...stylex.props(styles.checking)}>
          <Spinner size={14} />
          {t("setup.gitWaiting")}
        </div>
      )}
      <div {...stylex.props(styles.actions)}>
        <Button variant="secondary" onClick={() => void skip()}>
          {t("setup.skip")}
        </Button>
        <Button
          onClick={() => {
            void client.installCommandLineTools();
            setWaiting(true);
          }}
        >
          {waiting ? t("setup.gitAgain") : t("setup.gitInstall")}
        </Button>
      </div>
    </div>
  );
}

function NetworkStep({
  client,
  status,
  reason,
  onDone,
}: {
  client: GookoClient;
  status: SetupStatus;
  reason: NetworkReason | undefined;
  onDone: () => Promise<unknown>;
}) {
  const t = useT();
  const [mode, setMode] = useState<"direct" | "proxy">(status.network.proxy ? "proxy" : "direct");
  const [proxy, setProxy] = useState(status.network.proxy ?? "");
  const [detected, setDetected] = useState(false);
  // Conversations always take the proxy; whether Gooko's own requests do is the owner's choice.
  const [everything, setEverything] = useState(status.network.everything === true);
  const [busy, setBusy] = useState<"check" | "save" | null>(null);
  const [results, setResults] = useState<ProxyCheckResult[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    // This Mac's own proxy (only when the app runs on the host it sets up).
    if (!client.isLocal) return;
    void client.systemProxy().then((found) => {
      if (!found) return;
      setProxy((current) => current || found);
      setMode("proxy");
      setDetected(true);
    });
  }, [client]);
  const value = mode === "proxy" ? proxy.trim() : "";
  const scope = everything ? "all" : "conversations";
  const check = async () => {
    setBusy("check");
    setError("");
    try {
      setResults((await client.request<{ results: ProxyCheckResult[] }>("check_proxy", { httpProxy: value, httpProxyScope: scope })).results);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(null);
    }
  };
  const save = async () => {
    setBusy("save");
    setError("");
    try {
      await client.request("save_settings", { httpProxy: value, ...(value ? { httpProxyScope: scope } : {}) });
      await onDone();
    } catch (reason) {
      setError(errorText(reason));
      setBusy(null);
    }
  };
  return (
    <div {...stylex.props(styles.pane)}>
      <p {...stylex.props(styles.desc)}>{t(reason ? NETWORK_REASONS[reason] : "setup.networkDesc")}</p>
      <SegmentedControl
        aria-label={t("setup.networkTitle")}
        fullWidth
        value={mode}
        onChange={(next) => {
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
          placeholder={t("settings.httpProxyPlaceholder")}
          value={proxy}
          inputXstyle={sharedStyles.mono}
          spellCheck={false}
          autoFocus={!detected}
          onChange={(e) => {
            setProxy(e.target.value);
            setResults(null);
            setError("");
          }}
        />
      )}
      {mode === "proxy" && detected && <p {...stylex.props(local.note)}>{t("setup.networkDetected")}</p>}
      {mode === "proxy" && (
        <Switch
          size="sm"
          label={t("settings.httpProxyAll")}
          description={t("settings.httpProxyAllHint")}
          checked={everything}
          onCheckedChange={(next) => {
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
      {error && (
        <div {...stylex.props(styles.alert)} role="alert">
          <Icon icon={IconExclamationTriangle} size={15} className={stylex.props(styles.alertIcon).className} />
          <span>{error}</span>
        </div>
      )}
      <div {...stylex.props(styles.actions)}>
        <Button variant="secondary" loading={busy === "check"} disabled={busy === "save" || (mode === "proxy" && !value)} onClick={() => void check()}>
          {t("settings.httpProxyCheck")}
        </Button>
        <Button loading={busy === "save"} disabled={busy === "check" || (mode === "proxy" && !value)} onClick={() => void save()}>
          {t("setup.continue")}
        </Button>
      </div>
    </div>
  );
}

function ModelStep({
  client,
  status,
  onStatus,
  onDone,
}: {
  client: GookoClient;
  status: SetupStatus;
  onStatus: (next: SetupStatus) => void;
  onDone: () => Promise<unknown>;
}) {
  const t = useT();
  // A list that failed right after a sign-in is not "none": let the owner go on.
  const anySignIn = (s: SetupStatus) => s.models.unknown === true || s.models.providers.length > 0;
  const [signedIn, setSignedIn] = useState(anySignIn(status));
  const changed = () => void client.request<SetupStatus>("setup_status").then((next) => setSignedIn(anySignIn(next)));
  const skip = async () => onStatus(await client.request<SetupStatus>("setup_skip", { step: "model" }));
  return (
    <div {...stylex.props(styles.pane)}>
      <p {...stylex.props(styles.desc)}>{t("setup.modelDesc")}</p>
      <ModelSignIns client={client} onChanged={changed} />
      <div {...stylex.props(styles.actions)}>
        {!signedIn && (
          <Button variant="secondary" onClick={() => void skip()}>
            {t("setup.skip")}
          </Button>
        )}
        <Button disabled={!signedIn} onClick={() => void onDone()}>
          {t("setup.continue")}
        </Button>
      </div>
    </div>
  );
}

interface PickerModel {
  provider: string;
  id: string;
  name?: string;
}

function TestStep({
  client,
  status,
  onDone,
  onBack,
  onLater,
}: {
  client: GookoClient;
  status: SetupStatus;
  onDone: () => Promise<SetupStatus>;
  onBack: (step: SetupStep) => void;
  onLater: () => void;
}) {
  const t = useT();
  const [models, setModels] = useState<PickerModel[]>([]);
  const [model, setModel] = useState(status.models.mainReachable ? status.models.main : "");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ModelTest | undefined>();
  const [error, setError] = useState("");
  // The model saved as the default last, not the one the step opened with (a failed try of another one saved that).
  const saved = useRef(status.models.main);

  const run = useCallback(
    async (ref: string) => {
      setRunning(true);
      setResult(undefined);
      setError("");
      try {
        // The model chosen here is the one Gooko, the other assistants and new sessions use (a model pinned for Gooko
        // alone is dropped, or the test would never count for it).
        if (ref !== saved.current) {
          await client.request("save_settings", { model: ref, assistantModel: ref, mainModel: "" });
          saved.current = ref;
        }
        // The worker may take 30 s to start and 45 s to answer.
        const tested = await client.request<ModelTest>("model_auth", { action: "test", model: ref }, undefined, 100_000);
        setResult(tested);
        if (tested.ok) await onDone();
      } catch (reason) {
        setError(errorText(reason));
      } finally {
        setRunning(false);
      }
    },
    [client, onDone],
  );

  useEffect(() => {
    void client.request<{ models: PickerModel[] }>("list_models", { all: true }).then(
      (answer) => {
        setModels(answer.models);
        const first = answer.models[0];
        // The main model's provider is not signed in: offer one that is.
        if (!status.models.mainReachable && first) setModel(`${first.provider}/${first.id}`);
      },
      (reason) => setError(errorText(reason)),
    );
  }, [client, status.models.mainReachable]);

  // Straight away (once) when the main model can be reached; otherwise after one is picked.
  const autoRan = useRef(false);
  useEffect(() => {
    if (autoRan.current || !status.models.mainReachable) return;
    autoRan.current = true;
    void run(status.models.main);
  }, [run, status.models.main, status.models.mainReachable]);

  const options = models.map((m) => ({ value: `${m.provider}/${m.id}`, label: m.name ?? m.id, description: m.provider }));
  const failed = result && !result.ok;
  return (
    <div {...stylex.props(styles.pane)}>
      <p {...stylex.props(styles.desc)}>{t("setup.testDesc")}</p>
      <Select
        aria-label={t("setup.testModel")}
        value={model || null}
        placeholder={t("picker.choose")}
        options={options}
        onChange={(value) => setModel(value)}
        disabled={running}
      />
      {running && (
        <div {...stylex.props(styles.checking)}>
          <Spinner size={14} />
          {t("setup.testRunning")}
        </div>
      )}
      {(failed || error) && (
        <div {...stylex.props(styles.alert)} role="alert">
          <Icon icon={IconExclamationTriangle} size={15} className={stylex.props(styles.alertIcon).className} />
          <span {...stylex.props(local.alertBody)}>
            {!result
              ? t("setup.testCouldNotRun")
              : result.kind === "auth"
                ? t("setup.testAuth")
                : result.kind === "network"
                  ? t("setup.testNetwork")
                  : t("setup.testOther")}
            {(result?.error || error) && <small {...stylex.props(local.detail)}>{providerMessage(result?.error || error)}</small>}
          </span>
        </div>
      )}
      <div {...stylex.props(styles.actions)}>
        {!running && (
          <Button variant="secondary" onClick={onLater}>
            {t("setup.later")}
          </Button>
        )}
        {result?.kind === "auth" && (
          <Button variant="secondary" onClick={() => onBack("model")}>
            {t("setup.testSignInAgain")}
          </Button>
        )}
        {result?.kind === "network" && (
          <Button variant="secondary" onClick={() => onBack("network")}>
            {t("setup.testCheckNetwork")}
          </Button>
        )}
        <Button loading={running} disabled={!model} onClick={() => void run(model)}>
          {failed || error ? t("setup.testRetry") : t("setup.testSend")}
        </Button>
      </div>
    </div>
  );
}
