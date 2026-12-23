// First-run setup for the owner of a new install: the steps the server says are still due (src/setup/status.ts),
// one at a time, then the main conversation. Leaving halfway resumes where it stopped; an install that already works
// shows none. Server `model` and `test` fold into one inline Model & Verify step: select the default model before
// testing, lock it once connected, and enter the workspace when the owner clicks Open Gooko.

import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Spinner } from "@/components/ui/Spinner";
import { toast } from "@/components/ui/Toaster";
import { IconExclamationTriangle } from "@/icons/central";
import type { ModelTest } from "../../../../../src/model-auth/types.ts";
import type { NetworkReason, SetupStatus, SetupStep } from "../../../../../src/setup/types.ts";
import { type GookoClient, useClient } from "../../client.ts";
import { DEFAULT_GOOKO, gookoIdentityOf } from "../../components/GookoIdentity.tsx";
import { ProviderMark, providerLabel } from "../../components/ProviderMark.tsx";
import { useHostPlace } from "../../hostPlace.ts";
import { type ParamMessageKey, type PlainMessageKey, useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { styles } from "../Onboarding.styles.ts";
import { GookoFace } from "../onboarding/GookoFace.tsx";
import { OnboardingHead, OnboardingShell } from "../onboarding/OnboardingShell.tsx";
import { accountName } from "../settings/loginFlow.ts";
import { ModelSignIns } from "../settings/ModelSignIns.tsx";
import { setupStyles as local } from "./FirstRunSetup.styles.ts";
import {
  hasAnySignIn,
  initialModelVerifyState,
  modelRefOf,
  type PickerModelChoice,
  reduceModelVerify,
  sameSignIns,
  signInsMoved,
  toVisibleStep,
  type VisibleSetupStep,
  visibleSetupSteps,
} from "./modelVerifyState.ts";
import { NetworkStep } from "./NetworkStep.tsx";
import { type PickedSignIn, SignInChoices, type SignInHead, SignInPane } from "./SignInChoices.tsx";
import { STEP_TITLES } from "./setupSteps.ts";

/** Signing in and testing happen inside the model step without a new status, so the step tells the page where it is. */
interface ModelStage {
  readonly at: "signIn" | "choosing" | "testing" | "ready";
  /** The provider of the model being tested or in use, by name. */
  readonly provider?: string;
}
const MODEL_HEADS: Record<Exclude<ModelStage["at"], "ready">, { title: PlainMessageKey; subtitle: PlainMessageKey }> = {
  signIn: { title: "setup.modelTitle", subtitle: "setup.modelDesc" },
  choosing: { title: "setup.modelChooseTitle", subtitle: "setup.modelChooseHint" },
  testing: { title: "setup.modelTestingTitle", subtitle: "setup.modelTestingHint" },
};

/** Why the network step is shown, or its general description; it is the host's network, which may not be this computer's. */
const NETWORK_WHY = {
  env: "setup.networkWhyEnv",
  system: "setup.networkWhySystem",
  test: "setup.networkWhyTest",
  none: "setup.networkDesc",
} as const satisfies Record<NetworkReason | "none", PlainMessageKey>;
const NETWORK_WHY_REMOTE = {
  system: "setup.networkWhySystemRemote",
  test: "setup.networkWhyTestRemote",
  none: "setup.networkDescRemote",
} as const satisfies Record<Exclude<NetworkReason, "env"> | "none", ParamMessageKey>;

/** A provider's error is often its JSON body: its `message` is the part worth reading. */
const providerMessage = (error: string) => /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(error)?.[1] ?? error;

const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

interface Props {
  client: GookoClient;
  status: SetupStatus;
  steps: readonly SetupStep[];
  onStatus: (next: SetupStatus) => void;
  /** Sign-ins or the default model changed within the model step, which goes on by itself. */
  onModels: (next: SetupStatus["models"]) => void;
  connected: boolean;
  /** Leaves setup for now (it comes back at the next start while steps are due). */
  onLater: () => void;
  /** The computer was a step of its own just before. */
  hostStep: boolean;
  /** Back from the first screen: to the welcome screen, or to where setup was opened from. */
  onLeave?: () => void;
  leaving: boolean;
  /** Its skeleton was on the page until now. */
  still: boolean;
}

export function FirstRunSetup({ client, status, steps, hostStep, onStatus, onModels, connected, onLater, onLeave, leaving, still }: Props) {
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
  /** The account being signed in to, and what its screen says; Back returns to the list. */
  const [picked, setPicked] = useState<PickedSignIn>();
  const [signInHead, setSignInHead] = useState<SignInHead>();
  const pick = useCallback((next: PickedSignIn | undefined) => {
    setPicked(next);
    setSignInHead(undefined);
  }, []);
  const stage: ModelStage = modelStage ?? { at: step === "test" ? "choosing" : "signIn" };
  const gooko = gookoIdentityOf(useClient(client, () => client.conversations.find((c) => c.kind === "main")));
  const { isLocal, host } = useHostPlace(client);
  const remote = !isLocal;
  const networkReason = status.network.reason ?? (back === "network" ? "test" : undefined);
  const why = networkReason ?? "none";
  const networkWhy = remote && why !== "env" ? t(NETWORK_WHY_REMOTE[why], { host }) : t(NETWORK_WHY[why]);
  const ready = visibleStep === "model" && stage.at === "ready";
  const signingIn = visibleStep === "model" && stage.at === "signIn" && picked !== undefined;
  const of = hostStep || shown.includes("git") ? 3 : 2;
  const goBack =
    back === "network"
      ? () => setBack(undefined)
      : signingIn
        ? () => pick(undefined)
        : onLeave && (visibleStep !== "model" || stage.at === "signIn")
          ? onLeave
          : undefined;

  return (
    <OnboardingShell
      onBack={goBack}
      backDisabled={leaving}
      still={still}
      offline={!connected}
      mark={
        !ready ? undefined : gooko.src === DEFAULT_GOOKO.src ? (
          <GookoFace hop />
        ) : (
          <Avatar name={gooko.name} seed="gooko" shape="square" size={56} src={gooko.src} aria-hidden="true" />
        )
      }
      stage={{ at: visibleStep === "git" ? 1 : ready ? of : of - 1, of }}
      preview={{
        remote,
        host: "done",
        account: visibleStep !== "model" ? "pending" : ready ? "done" : stage.at === "testing" || signingIn ? "busy" : "pending",
        provider: signingIn ? accountName(picked.provider, picked.method) : stage.provider,
        ready,
        gooko,
      }}
    >
      <div key={visibleStep} {...stylex.props(local.step, hasChangedStep && (goingBack ? local.paneBack : local.paneForward))}>
        {visibleStep === "git" && (
          <>
            <OnboardingHead title={t(STEP_TITLES.git)} subtitle={t("setup.gitDesc")} />
            <GitStep client={client} onStatus={onStatus} />
          </>
        )}
        {visibleStep === "network" && <NetworkStep client={client} status={status} why={networkWhy} onDone={refresh} />}
        {visibleStep === "model" && (
          <>
            {stage.at === "ready" ? (
              // The last screen is the assistant's: what was set up is a line under it.
              <OnboardingHead title={t("setup.readyTitle", { name: gooko.name })} />
            ) : (
              <OnboardingHead
                title={signingIn ? (signInHead?.title ?? "") : t(MODEL_HEADS[stage.at].title)}
                subtitle={
                  signingIn ? signInHead?.intro : remote && stage.at === "signIn" ? t("setup.modelDescRemote", { host }) : t(MODEL_HEADS[stage.at].subtitle)
                }
              />
            )}
            <ModelVerifyStep
              client={client}
              status={status}
              picked={picked}
              onPick={pick}
              onSignInHead={setSignInHead}
              onStatus={onStatus}
              onModels={onModels}
              onDone={refresh}
              onBack={setBack}
              onLater={onLater}
              onStage={setModelStage}
            />
          </>
        )}
      </div>
    </OnboardingShell>
  );
}

function GitStep({ client, onStatus }: { client: GookoClient; onStatus: (next: SetupStatus) => void }) {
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
        <Button
          xstyle={styles.cta}
          disabled={skipping}
          onClick={() => {
            setError("");
            void client.installCommandLineTools();
            setWaiting(true);
          }}
        >
          {waiting ? t("setup.gitAgain") : t("setup.gitInstall")}
        </Button>
        <Button variant="ghost" xstyle={[styles.cta, styles.leave]} loading={skipping} onClick={() => void skip()}>
          {t("setup.skip")}
        </Button>
      </div>
    </div>
  );
}

function ModelVerifyStep({
  client,
  status,
  picked,
  onPick,
  onSignInHead,
  onStatus,
  onModels,
  onDone,
  onBack,
  onLater,
  onStage,
}: {
  client: GookoClient;
  status: SetupStatus;
  picked: PickedSignIn | undefined;
  onPick: (next: PickedSignIn | undefined) => void;
  onSignInHead: (head: SignInHead) => void;
  onStatus: (next: SetupStatus) => void;
  onModels: (next: SetupStatus["models"]) => void;
  onDone: () => Promise<SetupStatus>;
  onBack: (step: SetupStep) => void;
  onLater: () => void;
  onStage: (stage: ModelStage) => void;
}) {
  const t = useT();
  const [state, dispatch] = useReducer(reduceModelVerify, status.models, initialModelVerifyState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const at: ModelStage["at"] =
    state.phase === "unsigned" ? "signIn" : state.phase === "verified" ? "ready" : state.phase === "testing" ? "testing" : "choosing";
  const usedProvider = (state.verifiedModel ?? state.model).split("/")[0];
  useEffect(
    () => onStage({ at, provider: usedProvider ? accountName({ id: usedProvider, name: providerLabel(usedProvider) }, "oauth") : undefined }),
    [onStage, at, usedProvider],
  );
  // Sign-ins are managed in Settings; here they are for who used the wrong account.
  const [showSignIns, setShowSignIns] = useState(false);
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

  const takeSignIns = useCallback(
    (next: SetupStatus["models"]) => {
      // A test still on its way was for the sign-ins as they were.
      testSeq.current += 1;
      latestModelsMeta.current = next;
      savedModelRef.current = next.main;
      const hasSignIn = hasAnySignIn(next);
      dispatch({ type: "auth_changed", signedIn: hasSignIn, main: next.main, mainReachable: next.mainReachable });
      setModels([]);
      if (hasSignIn) setAuthTick((n) => n + 1);
      onPick(undefined);
    },
    [onPick],
  );
  // Asked again after the connection was lost: a sign-in may have gone through, or away, meanwhile.
  // biome-ignore lint/correctness/useExhaustiveDependencies: when a new status comes, not when the phase moves
  useEffect(() => {
    if (status.models !== latestModelsMeta.current && signInsMoved(state, latestModelsMeta.current.providers, status.models)) takeSignIns(status.models);
  }, [status.models, takeSignIns]);

  const handleAuthChanged = useCallback(() => {
    setActionError("");
    void client.request<SetupStatus>("setup_status").then(
      (next) => {
        if (!mountedRef.current) return;
        if (!sameSignIns(stateRef.current, latestModelsMeta.current.providers, next.models.providers)) takeSignIns(next.models);
        onModels(next.models);
      },
      (reason) => {
        if (!mountedRef.current) return;
        toast.error(errorText(reason));
        onPick(undefined);
      },
    );
  }, [client, onPick, onModels, takeSignIns]);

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
          // Back from the network page, the step starts over from the model picked here.
          latestModelsMeta.current = { ...latestModelsMeta.current, main: ref, mainReachable: true };
          onModels(latestModelsMeta.current);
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
    [client, onModels],
  );

  // Here the owner chooses and tests; the server, which does it for an install that left this for later, keeps out.
  useEffect(() => {
    void client.request("setup_skip", { step: "model", skip: false }).catch(() => undefined);
  }, [client]);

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
      const next = await client.request<SetupStatus>("setup_skip", { step: "model" });
      onStatus(next);
      // Signed in after all, there is still a model to test: later means that too.
      if (next.steps.length > 0) onLater();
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
      {state.phase === "unsigned" &&
        (picked ? (
          <SignInPane client={client} picked={picked} onHead={onSignInHead} onSignedIn={handleAuthChanged} />
        ) : (
          <SignInChoices client={client} onPick={onPick} onChanged={handleAuthChanged} onLater={() => void skip()} leaving={skipping} />
        ))}
      {state.phase !== "unsigned" && !isVerified && !isTesting && (
        <>
          <Select
            size="lg"
            aria-label={t("setup.modelDefault")}
            value={state.model || null}
            placeholder={listLoading ? t("chat.loading") : t("picker.choose")}
            options={options}
            onChange={(value) => dispatch({ type: "select_model", model: value })}
            disabled={listLoading}
          />
          {showSignIns ? (
            <ModelSignIns client={client} onChanged={handleAuthChanged} embedded />
          ) : (
            <button type="button" {...stylex.props(local.more)} onClick={() => setShowSignIns(true)}>
              {t("setup.modelOtherAccount")}
            </button>
          )}
        </>
      )}

      {(isVerified || isTesting) && (
        <div {...stylex.props(local.verifiedRow)} role="status">
          <span {...stylex.props(local.verifiedLogo)} aria-hidden="true">
            <ProviderMark provider={activeProvider} size={18} />
          </span>
          <span {...stylex.props(local.verifiedText)}>
            <span {...stylex.props(local.verifiedModel)}>{activeLabel}</span>
            {activeProvider && <span {...stylex.props(local.verifiedProvider)}>{providerLabel(activeProvider)}</span>}
          </span>
          {isVerified ? <StatusText tone="ok">{t("setup.modelVerifyOk")}</StatusText> : <Spinner size={14} />}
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

      {!isTesting && state.phase !== "unsigned" && (
        <div {...stylex.props(styles.actions)}>
          {isVerified ? (
            <Button autoFocus xstyle={styles.cta} loading={finishing} onClick={() => void finish()}>
              {t("setup.start")}
            </Button>
          ) : (
            <>
              <Button
                xstyle={styles.cta}
                loading={listFailed && listLoading}
                disabled={(!state.model && !listFailed) || listLoading}
                onClick={() => (listFailed ? setAuthTick((n) => n + 1) : void runTest(state.model))}
              >
                {isFailed ? t("setup.testRetry") : t("setup.continue")}
              </Button>
              {isFailed && state.result?.kind === "network" && (
                <Button variant="secondary" xstyle={styles.cta} onClick={() => onBack("network")}>
                  {t("setup.testCheckNetwork")}
                </Button>
              )}
              <Button variant="ghost" xstyle={[styles.cta, styles.leave]} onClick={onLater}>
                {t("setup.later")}
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
