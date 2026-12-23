// First-run setup for the owner of a new install: the steps the server says are still due (src/setup/status.ts),
// one at a time, then the main conversation. Leaving halfway resumes where it stopped; an install that already works
// shows none. Server `model` and `test` fold into one inline Model & Verify step: select the default model before
// testing, lock it once connected, and enter the workspace when the owner clicks Open Gooko.

import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { Tick } from "@/components/ui/floating";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { Spinner } from "@/components/ui/Spinner";
import { Switch } from "@/components/ui/Switch";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toaster";
import { IconCodeBrackets, IconExclamationTriangle, IconGlobe2, IconSparkle } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import type { ModelTest } from "../../../../../src/model-auth/types.ts";
import type { NetworkReason, SetupStatus, SetupStep } from "../../../../../src/setup/types.ts";
import type { GookoClient } from "../../client.ts";
import { ProviderMark, providerLabel } from "../../components/ProviderMark.tsx";
import { type PlainMessageKey, useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { styles } from "../Onboarding.styles.ts";
import { OnboardingHead, OnboardingMark, OnboardingShell } from "../onboarding/OnboardingShell.tsx";
import { ModelSignIns } from "../settings/ModelSignIns.tsx";
import { proxyCheckText } from "../settings/proxyCheckText.ts";
import type { ProxyCheckResult } from "../settings/types.ts";
import { setupStyles as local } from "./FirstRunSetup.styles.ts";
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

const STEP_ICONS = { git: IconCodeBrackets, network: IconGlobe2, model: IconSparkle } as const;

const VISIBLE_STEP_LABELS: Record<VisibleSetupStep, PlainMessageKey> = {
  git: "setup.step.git",
  network: "setup.step.network",
  model: "setup.step.model",
};

/** Signing in and testing happen inside the model step without a new status, so the step tells the title where it is. */
type ModelStage = "signIn" | "choosing" | "ready";
const MODEL_TITLES: Record<ModelStage, PlainMessageKey> = {
  signIn: "setup.modelTitle",
  choosing: "setup.modelChooseTitle",
  ready: "setup.modelReadyTitle",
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
  const prevStepRef = useRef<VisibleSetupStep>(visibleStep);
  const prevIndex = shown.indexOf(prevStepRef.current);
  const currentIndex = shown.indexOf(visibleStep);
  const hasChangedStep = prevStepRef.current !== visibleStep;
  const goingBack = back === "network" || (currentIndex >= 0 && prevIndex >= 0 && currentIndex < prevIndex);
  useEffect(() => {
    prevStepRef.current = visibleStep;
  }, [visibleStep]);

  const refresh = useCallback(async () => {
    const next = await client.request<SetupStatus>("setup_status");
    setBack(undefined);
    onStatus(next);
    return next;
  }, [client, onStatus]);

  const [modelStage, setModelStage] = useState<ModelStage>();
  const stage = modelStage ?? (step === "test" ? "choosing" : "signIn");
  const titleKey: PlainMessageKey = visibleStep === "model" ? MODEL_TITLES[stage] : STEP_TITLES[step];

  const stepper = (
    <ol {...stylex.props(local.stepper)}>
      {shown.map((s, i) => {
        const done = i < currentIndex;
        const current = i === currentIndex;
        return (
          <li key={s} aria-current={current ? "step" : undefined} {...stylex.props(local.stepItem)}>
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
  );

  return (
    <OnboardingShell
      // Provider lists need the room; the verified model is one row and keeps the narrow column.
      wide={visibleStep === "model" && stage !== "ready"}
      onBack={back === "network" ? () => setBack(undefined) : undefined}
      // The steps sit at the foot of the page: where you are, out of the way of what you do.
      footer={shown.length > 1 && currentIndex >= 0 ? stepper : undefined}
    >
      <OnboardingHead icon={<OnboardingMark icon={STEP_ICONS[visibleStep]} />} title={t(titleKey)} />
      <div key={visibleStep} {...stylex.props(hasChangedStep && (goingBack ? local.paneBack : local.paneForward))}>
        {visibleStep === "git" && <GitStep client={client} status={status} onStatus={onStatus} />}
        {visibleStep === "network" && (
          <NetworkStep
            client={client}
            status={status}
            reason={status.network.reason ?? (back === "network" ? "test" : undefined)}
            onDone={refresh}
            onBack={back === "network" ? () => setBack(undefined) : undefined}
          />
        )}
        {visibleStep === "model" && (
          <ModelVerifyStep client={client} status={status} onStatus={onStatus} onDone={refresh} onBack={setBack} onLater={onLater} onStage={setModelStage} />
        )}
      </div>
    </OnboardingShell>
  );
}

function GitStep({ client, onStatus }: { client: GookoClient; status: SetupStatus; onStatus: (next: SetupStatus) => void }) {
  const t = useT();
  const [waiting, setWaiting] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const [error, setError] = useState("");
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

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

  const skip = async () => {
    setSkipping(true);
    setError("");
    try {
      onStatus(await client.request<SetupStatus>("setup_skip", { step: "git" }));
    } catch (reason) {
      if (mountedRef.current) setError(errorText(reason));
    } finally {
      if (mountedRef.current) setSkipping(false);
    }
  };

  return (
    <div {...stylex.props(styles.pane)}>
      <p {...stylex.props(styles.desc)}>{t("setup.gitDesc")}</p>
      {waiting && (
        <div {...stylex.props(styles.checking)}>
          <Spinner size={14} />
          {t("setup.gitWaiting")}
        </div>
      )}
      {error && (
        <div {...stylex.props(styles.alert)} role="alert">
          <Icon icon={IconExclamationTriangle} size={15} className={stylex.props(styles.alertIcon).className} />
          <span>{error}</span>
        </div>
      )}
      <div {...stylex.props(styles.actions)}>
        <Button variant="secondary" loading={skipping} onClick={() => void skip()}>
          {t("setup.skip")}
        </Button>
        <Button
          disabled={skipping}
          onClick={() => {
            setError("");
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
  onBack,
}: {
  client: GookoClient;
  status: SetupStatus;
  reason: NetworkReason | undefined;
  onDone: () => Promise<unknown>;
  onBack?: () => void;
}) {
  const t = useT();
  const envLocked = status.network.source === "env";
  const [mode, setMode] = useState<"direct" | "proxy">(status.network.proxy ? "proxy" : "direct");
  const [proxy, setProxy] = useState(status.network.proxy ?? "");
  const [detected, setDetected] = useState(false);
  // Conversations always take the proxy; whether Gooko's own requests do is the owner's choice.
  const [everything, setEverything] = useState(status.network.everything === true);
  const [busy, setBusy] = useState<"check" | "save" | null>(null);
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
  const save = async () => {
    setBusy("save");
    setError("");
    try {
      if (!envLocked) {
        await client.request("save_settings", { httpProxy: value, ...(value ? { httpProxyScope: scope } : {}) });
      }
      if (onBack) onBack();
      else await onDone();
    } catch (err) {
      if (mountedRef.current) setError(errorText(err));
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  return (
    <div {...stylex.props(styles.pane)}>
      <p {...stylex.props(styles.desc)}>{t(reason ? NETWORK_REASONS[reason] : "setup.networkDesc")}</p>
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
      {mode === "proxy" && detected && !envLocked && <p {...stylex.props(local.note)}>{t("setup.networkDetected")}</p>}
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
        <Button loading={busy === "save"} disabled={busy === "check" || (!envLocked && mode === "proxy" && !value)} onClick={() => void save()}>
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
  onStage,
}: {
  client: GookoClient;
  status: SetupStatus;
  onStatus: (next: SetupStatus) => void;
  onDone: () => Promise<SetupStatus>;
  onBack: (step: SetupStep) => void;
  onLater: () => void;
  onStage: (stage: ModelStage) => void;
}) {
  const t = useT();
  const [state, dispatch] = useReducer(reduceModelVerify, status.models, initialModelVerifyState);
  const stage: ModelStage = state.phase === "unsigned" ? "signIn" : state.phase === "verified" ? "ready" : "choosing";
  useEffect(() => onStage(stage), [onStage, stage]);
  const [models, setModels] = useState<PickerModelChoice[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [actionError, setActionError] = useState("");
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
      setListLoading(true);
      void client
        .request<{ models: PickerModelChoice[] }>("list_models", { all: true })
        .then(
          (answer) => {
            if (!mountedRef.current || seq !== listSeq.current) return;
            setModels(answer.models);
            dispatch({ type: "models_loaded", models: answer.models, main: meta.main, mainReachable: meta.mainReachable });
          },
          (reason) => {
            if (!mountedRef.current || seq !== listSeq.current) return;
            dispatch({ type: "models_load_failed", error: errorText(reason) });
          },
        )
        .finally(() => {
          if (mountedRef.current && seq === listSeq.current) setListLoading(false);
        });
    },
    [client],
  );

  const handleAuthChanged = useCallback(() => {
    setActionError("");
    void client.request<SetupStatus>("setup_status").then(
      (next) => {
        if (!mountedRef.current) return;
        // A test still on its way was for the sign-ins as they were.
        testSeq.current += 1;
        latestModelsMeta.current = next.models;
        savedModelRef.current = next.models.main;
        const hasSignIn = hasAnySignIn(next.models);
        dispatch({ type: "auth_changed", signedIn: hasSignIn, main: next.models.main, mainReachable: next.models.mainReachable });
        setModels([]);
        if (hasSignIn) setAuthTick((n) => n + 1);
      },
      (reason) => {
        if (mountedRef.current) toast.error(errorText(reason));
      },
    );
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
      setActionError("");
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

  const skip = async () => {
    setSkipping(true);
    setActionError("");
    try {
      onStatus(await client.request<SetupStatus>("setup_skip", { step: "model" }));
    } catch (reason) {
      if (mountedRef.current) setActionError(errorText(reason));
    } finally {
      if (mountedRef.current) setSkipping(false);
    }
  };
  const finish = async () => {
    setFinishing(true);
    setActionError("");
    try {
      await onDone();
    } catch (reason) {
      if (mountedRef.current) setActionError(errorText(reason));
    } finally {
      if (mountedRef.current) setFinishing(false);
    }
  };

  const options = models.map((m) => ({ value: modelRefOf(m), label: m.name ?? m.id, description: m.provider }));
  const activeRef = state.verifiedModel ?? state.model;
  const activeChoice = models.find((m) => modelRefOf(m) === activeRef);
  const activeLabel = activeChoice?.name ?? activeChoice?.id ?? (activeRef ? activeRef.split("/").slice(1).join("/") || activeRef : "");
  const activeProvider = activeChoice?.provider ?? (activeRef ? activeRef.split("/")[0] : "");
  const isTesting = state.phase === "testing";
  const isFailed = state.phase === "failed";
  const isVerified = state.phase === "verified";
  // The model list never came: trying again asks for it, not for a test of nothing.
  const listFailed = isFailed && !state.result && models.length === 0;

  return (
    <div {...stylex.props(styles.pane)}>
      {state.phase === "unsigned" && <p {...stylex.props(styles.desc)}>{t("setup.modelDesc")}</p>}
      {!isVerified && <ModelSignIns client={client} onChanged={handleAuthChanged} embedded />}

      {state.phase !== "unsigned" && !isVerified && (
        <div {...stylex.props(local.verifyPanel)}>
          <div {...stylex.props(local.verifyHead)}>
            <span {...stylex.props(local.verifyLabel)}>{t("setup.modelDefault")}</span>
          </div>
          <Select
            aria-label={t("setup.modelDefault")}
            value={state.model || null}
            placeholder={listLoading ? t("chat.loading") : t("picker.choose")}
            options={options}
            onChange={(value) => dispatch({ type: "select_model", model: value })}
            disabled={isTesting || listLoading}
          />
          <p {...stylex.props(local.note)}>{t("setup.modelDefaultHint")}</p>
        </div>
      )}

      {isVerified && (
        <div {...stylex.props(local.verifyPanel)} role="status">
          <div {...stylex.props(local.verifiedRow)}>
            <span {...stylex.props(local.verifiedLogo)} aria-hidden="true">
              <ProviderMark provider={activeProvider} size={16} />
            </span>
            <span {...stylex.props(local.verifiedText)}>
              <span {...stylex.props(local.verifiedModel)}>{activeLabel}</span>
              {activeProvider && <span {...stylex.props(local.verifiedProvider)}>{providerLabel(activeProvider)}</span>}
            </span>
            <StatusText tone="ok">{t("setup.modelVerifyOk")}</StatusText>
          </div>
          <p {...stylex.props(local.note)}>{t("setup.modelDefaultHint")}</p>
        </div>
      )}

      {isFailed && (
        <div {...stylex.props(styles.alert)} role="alert">
          <Icon icon={IconExclamationTriangle} size={15} className={stylex.props(styles.alertIcon).className} />
          <span {...stylex.props(local.alertBody)}>
            {listFailed
              ? t("setup.modelsLoadFailed")
              : !state.result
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

      {actionError && (
        <div {...stylex.props(styles.alert)} role="alert">
          <Icon icon={IconExclamationTriangle} size={15} className={stylex.props(styles.alertIcon).className} />
          <span>{actionError}</span>
        </div>
      )}

      <div {...stylex.props(styles.actions)}>
        {state.phase === "unsigned" && (
          <Button variant="secondary" loading={skipping} onClick={() => void skip()}>
            {t("setup.skip")}
          </Button>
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
              loading={isTesting || (listFailed && listLoading)}
              disabled={(!state.model && !listFailed) || listLoading}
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
