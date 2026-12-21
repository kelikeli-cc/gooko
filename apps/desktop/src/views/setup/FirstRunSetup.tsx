// First-run setup for the owner of a new install: the steps the server says are still due (src/setup/status.ts),
// one at a time, then the main conversation. Leaving halfway resumes where it stopped; an install that already works
// shows none. Server `model` and `test` fold into one inline Model & Verify step: select the default model before
// testing, lock it once connected, and enter the workspace when the owner clicks Open Gooko.

import * as stylex from "@stylexjs/stylex";
import { noop } from "@tanstack/react-query";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { Tick } from "@/components/ui/floating";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { Spinner } from "@/components/ui/Spinner";
import { Switch } from "@/components/ui/Switch";
import { TextField } from "@/components/ui/TextField";
import { IconExclamationTriangle } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { colors, layout, motion, radii } from "@/theme/tokens.stylex";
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
import {
  hasAnySignIn,
  initialModelVerifyState,
  modelRefOf,
  type PickerModelChoice,
  reduceModelVerify,
  toVisibleStep,
  type VisibleSetupStep,
  visibleSetupSteps,
} from "./modelVerifyState.ts";
import { STEP_TITLES } from "./setupSteps.ts";

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;

const slideForward = stylex.keyframes({
  from: { opacity: 0, transform: "translateX(10px)" },
  to: { opacity: 1, transform: "translateX(0)" },
});

const slideBack = stylex.keyframes({
  from: { opacity: 0, transform: "translateX(-10px)" },
  to: { opacity: 1, transform: "translateX(0)" },
});

const local = stylex.create({
  wide: { maxWidth: 560 },
  note: { margin: 0, fontSize: 12, color: colors.muted, lineHeight: 1.45 },
  results: { display: "flex", flexDirection: "column", gap: 2, fontSize: 12 },
  // Named stepper: ordered list of due steps with self-drawing checkmarks and scaleX hairline connectors.
  stepper: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  stepItem: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    flexShrink: 0,
  },
  stepCircle: {
    display: "grid",
    placeItems: "center",
    width: 18,
    height: 18,
    flexShrink: 0,
    borderRadius: "50%",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.lineStrong,
    color: colors.muted,
    fontSize: 11.5,
    fontWeight: 550,
    fontVariantNumeric: "tabular-nums",
    transitionProperty: "background-color, border-color, color",
    transitionDuration: motion.base,
    transitionTimingFunction: layout.ease,
  },
  stepCircleCurrent: {
    borderColor: colors.strong,
    color: colors.strong,
  },
  stepCircleDone: {
    borderColor: colors.button,
    backgroundColor: colors.button,
    color: colors.onButton,
  },
  stepLabel: {
    fontSize: 12,
    color: colors.muted,
    whiteSpace: "nowrap",
    transitionProperty: "color",
    transitionDuration: motion.base,
    transitionTimingFunction: layout.ease,
  },
  stepLabelCurrent: {
    color: colors.strong,
    fontWeight: 550,
  },
  stepItemGrow: { flexGrow: 1, flexShrink: 1 },
  connector: {
    position: "relative",
    flex: 1,
    height: 2,
    minWidth: 12,
    borderRadius: 2,
    backgroundColor: colors.line,
    overflow: "hidden",
  },
  connectorFill: {
    position: "absolute",
    inset: 0,
    borderRadius: 2,
    backgroundColor: colors.ink,
    transformOrigin: "left center",
    transform: "scaleX(0)",
    transitionProperty: "transform",
    transitionDuration: motion.panel,
    transitionTimingFunction: layout.ease,
  },
  connectorFillDone: {
    transform: "scaleX(1)",
  },
  paneForward: {
    animationName: { default: slideForward, [REDUCED_MOTION]: "none" },
    animationDuration: motion.base,
    animationTimingFunction: layout.ease,
    animationFillMode: "both",
  },
  paneBack: {
    animationName: { default: slideBack, [REDUCED_MOTION]: "none" },
    animationDuration: motion.base,
    animationTimingFunction: layout.ease,
    animationFillMode: "both",
  },
  alertBody: { display: "flex", flexDirection: "column", gap: 4, minWidth: 0 },
  detail: { fontSize: 11.5, opacity: 0.85, overflowWrap: "anywhere" },
  verifyPanel: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    padding: 12,
    borderRadius: radii.md,
    backgroundColor: colors.tray,
    borderWidth: "0.5px",
    borderStyle: "solid",
    borderColor: colors.line,
  },
  verifyHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  verifyLabel: {
    fontSize: 12,
    fontWeight: 550,
    color: colors.strong,
  },
  verifiedModel: {
    fontSize: 13,
    fontWeight: 550,
    color: colors.strong,
  },
  verifiedProvider: {
    fontSize: 12,
    color: colors.muted,
  },
});

const VISIBLE_STEP_LABELS: Record<VisibleSetupStep, PlainMessageKey> = {
  git: "setup.step.git",
  network: "setup.step.network",
  model: "setup.step.model",
};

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
  // A failed connectivity test can send the owner back to configure an HTTP proxy.
  const [back, setBack] = useState<SetupStep | undefined>();
  const step = back ?? steps[0]!;
  const visibleStep = toVisibleStep(step);
  // Counted among the visible steps due when setup opened (collapsing server `model` + `test` into one `Model` step).
  const [shown] = useState<readonly VisibleSetupStep[]>(() => visibleSetupSteps(steps));
  const lastStepIndexRef = useRef(Math.max(0, shown.indexOf(visibleStep)));
  const currentIndex = shown.indexOf(visibleStep);
  const goingBack = currentIndex >= 0 && currentIndex < lastStepIndexRef.current;
  const hasChangedStep = currentIndex !== lastStepIndexRef.current;
  useEffect(() => {
    if (currentIndex >= 0) lastStepIndexRef.current = currentIndex;
  }, [currentIndex]);

  const refresh = useCallback(async () => {
    const next = await client.request<SetupStatus>("setup_status");
    setBack(undefined);
    onStatus(next);
    return next;
  }, [client, onStatus]);

  // Signing in happens inside the step without a new status, so the step tells the title when it moves on to choosing.
  const [modelSignedIn, setModelSignedIn] = useState<boolean>();
  const choosing = visibleStep === "model" && (modelSignedIn ?? step === "test");
  const titleKey: PlainMessageKey = choosing ? "setup.modelChooseTitle" : STEP_TITLES[step];

  return (
    <div {...stylex.props(styles.page)}>
      <div {...stylex.props(styles.langCorner)}>
        <LanguageSelect size="sm" xstyle={styles.langSelect} />
      </div>
      <div {...stylex.props(styles.card, visibleStep === "model" && local.wide)}>
        <div {...stylex.props(styles.head)}>
          <Avatar name="Gooko" seed="gooko" shape="square" size={40} src={gookoAvatarUrl} aria-hidden="true" />
          <div {...stylex.props(styles.titleGroup)}>
            <h1 {...stylex.props(styles.title)}>{t(titleKey)}</h1>
          </div>
        </div>
        {shown.length > 1 && currentIndex >= 0 && (
          <ol {...stylex.props(local.stepper)}>
            {shown.map((s, i) => {
              const done = i < currentIndex;
              const current = i === currentIndex;
              return (
                <li key={s} aria-current={current ? "step" : undefined} {...stylex.props(local.stepItem, i < shown.length - 1 && local.stepItemGrow)}>
                  <span {...stylex.props(local.stepCircle, current && local.stepCircleCurrent, done && local.stepCircleDone)} aria-hidden="true">
                    {done ? <Tick /> : i + 1}
                  </span>
                  <span {...stylex.props(local.stepLabel, current && local.stepLabelCurrent)}>{t(VISIBLE_STEP_LABELS[s])}</span>
                  {i < shown.length - 1 && (
                    <span {...stylex.props(local.connector)} aria-hidden="true">
                      <span {...stylex.props(local.connectorFill, done && local.connectorFillDone)} />
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        )}
        <div key={visibleStep} {...stylex.props(hasChangedStep && (goingBack ? local.paneBack : local.paneForward))}>
          {visibleStep === "git" && <GitStep client={client} status={status} onStatus={onStatus} />}
          {visibleStep === "network" && (
            <NetworkStep client={client} status={status} reason={status.network.reason ?? (back === "network" ? "test" : undefined)} onDone={refresh} />
          )}
          {visibleStep === "model" && (
            <ModelVerifyStep
              client={client}
              status={status}
              onStatus={onStatus}
              onDone={refresh}
              onBack={setBack}
              onLater={onLater}
              onSignedIn={setModelSignedIn}
            />
          )}
        </div>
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

function ModelVerifyStep({
  client,
  status,
  onStatus,
  onDone,
  onBack,
  onLater,
  onSignedIn,
}: {
  client: GookoClient;
  status: SetupStatus;
  onStatus: (next: SetupStatus) => void;
  onDone: () => Promise<SetupStatus>;
  onBack: (step: SetupStep) => void;
  onLater: () => void;
  onSignedIn: (signedIn: boolean) => void;
}) {
  const t = useT();
  const [state, dispatch] = useReducer(reduceModelVerify, status.models, initialModelVerifyState);
  const signedIn = state.phase !== "unsigned";
  useEffect(() => onSignedIn(signedIn), [onSignedIn, signedIn]);
  const [models, setModels] = useState<PickerModelChoice[]>([]);
  const [finishing, setFinishing] = useState(false);
  const [authTick, setAuthTick] = useState(0);
  const latestModelsMeta = useRef(status.models);
  // The last model saved as the global default on the host; updated only when the user runs a test for a different model.
  const savedModelRef = useRef(status.models.main);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Only the newest list and the newest test count: a sign-in change or a second try makes an earlier answer stale.
  const listSeq = useRef(0);
  const testSeq = useRef(0);
  const refreshModels = useCallback(
    (meta: SetupStatus["models"]) => {
      const seq = ++listSeq.current;
      void client.request<{ models: PickerModelChoice[] }>("list_models", { all: true }).then(
        (answer) => {
          if (!mountedRef.current || seq !== listSeq.current) return;
          setModels(answer.models);
          dispatch({ type: "models_loaded", models: answer.models, main: meta.main, mainReachable: meta.mainReachable });
        },
        (reason) => {
          if (!mountedRef.current || seq !== listSeq.current) return;
          dispatch({ type: "models_load_failed", error: errorText(reason) });
        },
      );
    },
    [client],
  );

  const handleAuthChanged = useCallback(() => {
    void client.request<SetupStatus>("setup_status").then((next) => {
      if (!mountedRef.current) return;
      // A test still on its way was for the sign-ins as they were.
      testSeq.current += 1;
      latestModelsMeta.current = next.models;
      savedModelRef.current = next.models.main;
      const signedIn = hasAnySignIn(next.models);
      dispatch({ type: "auth_changed", signedIn, main: next.models.main, mainReachable: next.models.mainReachable });
      if (signedIn) setAuthTick((n) => n + 1);
      else setModels([]);
    }, noop);
  }, [client]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `authTick` re-fetches models after each sign-in change
  useEffect(() => {
    if (state.phase === "unsigned" || state.phase === "verified") return;
    refreshModels(latestModelsMeta.current);
  }, [state.phase === "unsigned", authTick, refreshModels]);

  const runTest = useCallback(
    async (ref: string) => {
      const seq = ++testSeq.current;
      const current = () => mountedRef.current && seq === testSeq.current;
      dispatch({ type: "test_started", model: ref });
      try {
        if (ref !== savedModelRef.current) {
          await client.request("save_settings", { model: ref, assistantModel: ref, mainModel: "" });
          savedModelRef.current = ref;
        }
        // The worker may take 30 s to start and 45 s to answer.
        const tested = await client.request<ModelTest>("model_auth", { action: "test", model: ref }, undefined, 100_000);
        if (!current()) return;
        if (tested.ok) {
          dispatch({ type: "test_succeeded", model: ref, result: tested });
        } else {
          dispatch({ type: "test_failed", result: tested, error: "" });
        }
      } catch (reason) {
        if (!current()) return;
        dispatch({ type: "test_failed", error: errorText(reason) });
      }
    },
    [client],
  );

  // Auto-test once only when the already-configured default model is reachable.
  const autoRanRef = useRef(false);
  useEffect(() => {
    if (autoRanRef.current || state.phase !== "pick_model" || !state.autoTestPending || !state.model) return;
    autoRanRef.current = true;
    void runTest(state.model);
  }, [runTest, state.autoTestPending, state.model, state.phase]);

  const skip = async () => onStatus(await client.request<SetupStatus>("setup_skip", { step: "model" }));
  const finish = async () => {
    setFinishing(true);
    try {
      await onDone();
    } finally {
      if (mountedRef.current) setFinishing(false);
    }
  };

  const options = models.map((m) => ({ value: modelRefOf(m), label: m.name ?? m.id, description: m.provider }));
  const verifiedChoice = models.find((m) => modelRefOf(m) === state.verifiedModel);
  const verifiedLabel = verifiedChoice?.name ?? verifiedChoice?.id ?? state.verifiedModel ?? "";
  const verifiedProvider = verifiedChoice?.provider ?? state.verifiedModel?.split("/")[0] ?? "";
  const isTesting = state.phase === "testing";
  const isFailed = state.phase === "failed";
  const isVerified = state.phase === "verified";
  // The model list never came: trying again asks for it, not for a test of nothing.
  const listFailed = isFailed && !state.result && models.length === 0;

  return (
    <div {...stylex.props(styles.pane)}>
      {!isVerified && <p {...stylex.props(styles.desc)}>{t("setup.modelDesc")}</p>}
      {!isVerified && <ModelSignIns client={client} onChanged={handleAuthChanged} embedded />}

      {state.phase !== "unsigned" && !isVerified && (
        <div {...stylex.props(local.verifyPanel)}>
          <div {...stylex.props(local.verifyHead)}>
            <span {...stylex.props(local.verifyLabel)}>{t("setup.modelDefault")}</span>
          </div>
          <Select
            aria-label={t("setup.modelDefault")}
            value={state.model || null}
            placeholder={t("picker.choose")}
            options={options}
            onChange={(value) => dispatch({ type: "select_model", model: value })}
            disabled={isTesting}
          />
          <p {...stylex.props(local.note)}>{t("setup.modelDefaultHint")}</p>
        </div>
      )}

      {isVerified && (
        <div {...stylex.props(local.verifyPanel)} role="status">
          <div {...stylex.props(local.verifyHead)}>
            <StatusText tone="ok">{t("setup.modelVerifyOk")}</StatusText>
            {verifiedProvider && <span {...stylex.props(local.verifiedProvider)}>{verifiedProvider}</span>}
          </div>
          <span {...stylex.props(local.verifiedModel)}>{verifiedLabel}</span>
          <p {...stylex.props(local.note)}>{t("setup.modelDefaultHint")}</p>
        </div>
      )}

      {isFailed && (
        <div {...stylex.props(styles.alert)} role="alert">
          <Icon icon={IconExclamationTriangle} size={15} className={stylex.props(styles.alertIcon).className} />
          <span {...stylex.props(local.alertBody)}>
            {!state.result
              ? t("setup.testCouldNotRun")
              : state.result.kind === "auth"
                ? t("setup.testAuth")
                : state.result.kind === "network"
                  ? t("setup.testNetwork")
                  : t("setup.testOther")}
            {(state.result?.error || state.error) && <small {...stylex.props(local.detail)}>{providerMessage(state.result?.error || state.error)}</small>}
          </span>
        </div>
      )}

      <div {...stylex.props(styles.actions)}>
        {state.phase === "unsigned" && (
          <>
            <Button variant="secondary" onClick={() => void skip()}>
              {t("setup.skip")}
            </Button>
            <Button disabled>{t("setup.continue")}</Button>
          </>
        )}
        {state.phase !== "unsigned" && !isVerified && (
          <>
            {!isTesting && (
              <Button variant="secondary" onClick={onLater}>
                {t("setup.later")}
              </Button>
            )}
            {isFailed && state.result?.kind === "network" && (
              <Button variant="secondary" onClick={() => onBack("network")}>
                {t("setup.testCheckNetwork")}
              </Button>
            )}
            <Button
              loading={isTesting}
              disabled={!state.model && !listFailed}
              onClick={() => (listFailed ? setAuthTick((n) => n + 1) : void runTest(state.model))}
            >
              {isTesting ? t("setup.modelVerifyChecking") : isFailed ? t("setup.testRetry") : t("setup.modelVerifyAction")}
            </Button>
          </>
        )}
        {isVerified && (
          <Button autoFocus loading={finishing} onClick={() => void finish()}>
            {t("setup.finish")}
          </Button>
        )}
      </div>
    </div>
  );
}
