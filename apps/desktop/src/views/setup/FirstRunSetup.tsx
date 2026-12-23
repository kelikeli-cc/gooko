// First-run setup for the owner of a new install: the steps the server says are still due (src/setup/status.ts),
// one at a time, then the main conversation. Leaving halfway resumes where it stopped; an install that already works
// shows none. Server `model` and `test` fold into one step: sign in, and the server picks a model and tests it; a person
// is asked only when that did not work or the provider's models are not known.

import * as stylex from "@stylexjs/stylex";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Spinner } from "@/components/ui/Spinner";
import { toast } from "@/components/ui/Toaster";
import { IconExclamationTriangle } from "@/icons/central";
import type { NetworkReason, SetupStatus, SetupStep } from "../../../../../src/setup/types.ts";
import { recommendedModel } from "../../../../../src/shared/recommended-model.ts";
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
import { settingsKeys } from "../settings/queries.ts";
import { setupStyles as local } from "./FirstRunSetup.styles.ts";
import { type ModelStage, modelStage, toVisibleStep, type VisibleSetupStep, visibleSetupSteps } from "./modelStage.ts";
import { NetworkStep } from "./NetworkStep.tsx";
import { type PickedSignIn, SignInChoices, type SignInHead, SignInPane } from "./SignInChoices.tsx";
import { STEP_TITLES } from "./setupSteps.ts";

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

const FAILED: Record<NonNullable<ModelStage["failed"]>["kind"], PlainMessageKey> = {
  list: "setup.modelsLoadFailed",
  auth: "setup.testAuth",
  network: "setup.testNetwork",
  other: "setup.testOther",
};

interface Model {
  readonly provider: string;
  readonly id: string;
  readonly name?: string;
}
const refOf = (m: Model) => `${m.provider}/${m.id}`;

/** A provider's error is often its JSON body: its `message` is the part worth reading. */
const providerMessage = (error: string) => /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(error)?.[1] ?? error;

const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

interface Props {
  client: GookoClient;
  status: SetupStatus;
  steps: readonly SetupStep[];
  onStatus: (next: SetupStatus) => void;
  /** How the model step is getting on: it stays the step shown until it is left. */
  onModel: (next: SetupStatus) => void;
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

export function FirstRunSetup({ client, status, steps, hostStep, onStatus, onModel, connected, onLater, onLeave, leaving, still }: Props) {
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

  /** The account being signed in to, and what its screen says; Back returns to the list. */
  const [picked, setPicked] = useState<PickedSignIn>();
  const [signInHead, setSignInHead] = useState<SignInHead>();
  const pick = useCallback((next: PickedSignIn | undefined) => {
    setPicked(next);
    setSignInHead(undefined);
  }, []);
  const stage = modelStage(status);
  const stageProvider = stage.model?.split("/")[0];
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
        provider: signingIn
          ? accountName(picked.provider, picked.method)
          : stageProvider && accountName({ id: stageProvider, name: providerLabel(stageProvider) }, "oauth"),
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
                title={signingIn ? (signInHead?.title ?? "") : t(stage.failed ? "setup.modelFailedTitle" : MODEL_HEADS[stage.at].title)}
                subtitle={
                  signingIn
                    ? signInHead?.intro
                    : remote && stage.at === "signIn"
                      ? t("setup.modelDescRemote", { host })
                      : stage.failed
                        ? undefined
                        : t(MODEL_HEADS[stage.at].subtitle)
                }
              />
            )}
            <ModelStep
              client={client}
              status={status}
              stage={stage}
              picked={picked}
              onPick={pick}
              onSignInHead={setSignInHead}
              onStatus={onStatus}
              onModel={onModel}
              onDone={refresh}
              onBack={setBack}
              onLater={onLater}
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

const POLL_MS = 1000;
/** Longer than the server gives a test (90 s). */
const OLD_TEST_MS = 100_000;

function ModelStep({
  client,
  status,
  stage,
  picked,
  onPick,
  onSignInHead,
  onStatus,
  onModel,
  onDone,
  onBack,
  onLater,
}: {
  client: GookoClient;
  status: SetupStatus;
  stage: ModelStage;
  picked: PickedSignIn | undefined;
  onPick: (next: PickedSignIn | undefined) => void;
  onSignInHead: (head: SignInHead) => void;
  onStatus: (next: SetupStatus) => void;
  onModel: (next: SetupStatus) => void;
  onDone: () => Promise<SetupStatus>;
  onBack: (step: SetupStep) => void;
  onLater: () => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  // Sign-ins are managed in Settings; here they are for who used the wrong account.
  const [showSignIns, setShowSignIns] = useState(false);
  const [models, setModels] = useState<readonly Model[]>();
  const [chosen, setChosen] = useState<string>();
  const [busy, setBusy] = useState<"skip" | "try" | "finish">();
  const [error, setError] = useState("");

  const handleAuthChanged = useCallback(() => {
    setError("");
    setChosen(undefined);
    void queryClient.invalidateQueries({ queryKey: settingsKeys.modelAuth });
    void client
      .request<SetupStatus>("setup_status")
      .then(onModel, (reason) => toast.error(errorText(reason)))
      .finally(() => onPick(undefined));
  }, [client, onModel, onPick, queryClient]);

  // The server is at it: asked how far it is. A lost connection is asked again.
  const testing = stage.at === "testing";
  useEffect(() => {
    if (!testing) return;
    let live = true;
    let inFlight = false;
    const timer = setInterval(() => {
      if (inFlight) return;
      inFlight = true;
      void client
        .request<SetupStatus>("setup_status")
        .then(
          (next) => live && onModel(next),
          () => undefined,
        )
        .finally(() => {
          inFlight = false;
        });
    }, POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [client, onModel, testing]);

  // Their names, and what there is to choose from; again for other accounts and after each try.
  const accounts = status.models.providers.join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `accounts` asks again
  useEffect(() => {
    if (stage.at === "signIn") return;
    let live = true;
    void client.request<{ models: Model[] }>("list_models", { all: true }).then(
      (answer) => live && setModels(answer.models),
      () => live && setModels([]),
    );
    return () => {
      live = false;
    };
  }, [client, accounts, stage.at]);

  const act = async (what: "skip" | "try" | "finish", run: () => Promise<unknown>) => {
    setBusy(what);
    setError("");
    try {
      await run();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(undefined);
    }
  };
  const skip = () =>
    act("skip", async () => {
      const next = await client.request<SetupStatus>("setup_skip", { step: "model" });
      onStatus(next);
      // Signed in after all, there is still a model to test: later means that too.
      if (next.steps.length > 0) onLater();
    });

  const tryModel = async () => {
    if (status.firstModel) return onModel(await client.request<SetupStatus>("setup_model", model ? { model } : {}));
    // A server from before `setup_model` leaves the saving and the testing to the app.
    if (model && model !== status.models.main) await client.request("save_settings", { model, assistantModel: model, mainModel: "" });
    await client.request("model_auth", { action: "test", ...(model ? { model } : {}) }, undefined, OLD_TEST_MS);
    onModel(await client.request<SetupStatus>("setup_status"));
  };

  const refs = new Set(models?.map(refOf));
  const suggested = models && recommendedModel(models);
  const model = [chosen, stage.model].find((ref) => ref && refs.has(ref)) ?? (suggested && refOf(suggested)) ?? "";
  const shown = stage.model && (models?.find((m) => refOf(m) === stage.model)?.name ?? stage.model.split("/").slice(1).join("/"));
  const provider = stage.model?.split("/")[0] ?? status.models.providers[0];
  const failed = stage.failed ?? (models?.length === 0 ? { kind: "list" as const, error: undefined } : undefined);

  return (
    <div {...stylex.props(styles.pane)}>
      {stage.at === "signIn" &&
        (picked ? (
          <SignInPane client={client} picked={picked} onHead={onSignInHead} onSignedIn={handleAuthChanged} />
        ) : (
          <SignInChoices client={client} onPick={onPick} onChanged={handleAuthChanged} onLater={() => void skip()} leaving={busy === "skip"} />
        ))}
      {stage.at === "choosing" && (
        <>
          <Select
            size="lg"
            aria-label={t("setup.modelDefault")}
            value={model || null}
            placeholder={models ? t("picker.choose") : t("chat.loading")}
            options={(models ?? []).map((m) => ({ value: refOf(m), label: m.name ?? m.id, description: m.provider }))}
            onChange={setChosen}
            disabled={!models?.length}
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

      {(testing || stage.at === "ready") && provider && (
        <div {...stylex.props(local.verifiedRow)} role="status">
          <span {...stylex.props(local.verifiedLogo)} aria-hidden="true">
            <ProviderMark provider={provider} size={18} />
          </span>
          <span {...stylex.props(local.verifiedText)}>
            {shown && <span {...stylex.props(local.verifiedModel)}>{shown}</span>}
            <span {...stylex.props(shown ? local.verifiedProvider : local.verifiedModel)}>{providerLabel(provider)}</span>
          </span>
          {testing ? <Spinner size={14} /> : <StatusText tone="ok">{t("setup.modelVerifyOk")}</StatusText>}
        </div>
      )}

      {stage.at === "choosing" && failed && (
        <div {...stylex.props(styles.alert)} role="alert">
          <Icon icon={IconExclamationTriangle} size={15} className={stylex.props(styles.alertIcon).className} />
          <span {...stylex.props(local.alertBody)}>
            {t(FAILED[failed.kind])}
            {failed.error && <small {...stylex.props(local.detail)}>{providerMessage(failed.error)}</small>}
          </span>
        </div>
      )}

      {error && (
        <div {...stylex.props(styles.alert)} role="alert">
          <Icon icon={IconExclamationTriangle} size={15} className={stylex.props(styles.alertIcon).className} />
          <span>{error}</span>
        </div>
      )}

      {stage.at === "ready" && (
        <div {...stylex.props(styles.actions)}>
          <Button autoFocus xstyle={styles.cta} loading={busy === "finish"} onClick={() => void act("finish", onDone)}>
            {t("setup.start")}
          </Button>
        </div>
      )}
      {stage.at === "choosing" && (
        <div {...stylex.props(styles.actions)}>
          <Button xstyle={styles.cta} loading={busy === "try"} disabled={!models} onClick={() => void act("try", tryModel)}>
            {failed ? t("setup.testRetry") : t("setup.continue")}
          </Button>
          {failed?.kind === "network" && (
            <Button variant="secondary" xstyle={styles.cta} onClick={() => onBack("network")}>
              {t("setup.testCheckNetwork")}
            </Button>
          )}
          {/* Nobody to ask then: the server picks for a provider it does not know, too. */}
          <Button variant="ghost" xstyle={[styles.cta, styles.leave]} loading={busy === "skip"} onClick={() => void skip()}>
            {t("setup.later")}
          </Button>
        </div>
      )}
    </div>
  );
}
