// First-run and re-pairing screen: choose Local (host Mac) or Remote (connect to another host Mac), inspect local service
// health without auto-restarting, and always confirm addresses & fingerprint before redeeming a remote pairing link.

import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { CodeBlock } from "@/components/ui/CodeBlock";
import { Spinner } from "@/components/ui/Spinner";
import { TextField } from "@/components/ui/TextField";
import {
  IconArrowRotateClockwise,
  IconArrowsRepeat,
  IconChainLink1,
  IconChevronRightMedium,
  IconExclamationTriangle,
  IconShield,
  IconStorage,
} from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import type { ConnectionStatus, GookoClient, LocalInstallStep, LocalServerStatus, SafePairLink } from "../client.ts";
import { type PlainMessageKey, useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { pairingAttempts, pairingErrorMessage, parseClientPairingLink, shortFingerprint } from "../pairing.ts";
import { styles } from "./Onboarding.styles.ts";
import { GookoFace } from "./onboarding/GookoFace.tsx";
import { shellStyles } from "./onboarding/OnboardingShell.styles.ts";
import { OnboardingHead, OnboardingShell } from "./onboarding/OnboardingShell.tsx";
import { loadSetup } from "./setup/loadSetup.ts";

type Step = "choose" | "local" | "remote";

const PAIR_STATUS: Partial<Record<ConnectionStatus, PlainMessageKey>> = {
  revoked: "status.revoked",
  unauthorized: "status.unauthorized",
  fingerprint: "pair.fingerprint",
};

const INSTALL_CMD = "scripts/launchd.sh install";
const SECURITY_URL = "https://github.com/yikZero/gooko/blob/main/SECURITY.md";

interface Props {
  client: GookoClient;
  status: ConnectionStatus;
  pendingPairLink?: SafePairLink;
  /** Said before connecting: whether the way here had a page of its own, which setup then counts as its first step. */
  onHostStep: (seen: boolean) => void;
}

export function Onboarding({ client, status, pendingPairLink, onHostStep }: Props) {
  const t = useT();
  const [step, setStep] = useState<Step>(() => (pendingPairLink ? "remote" : "choose"));
  const [navDir, setNavDir] = useState<"forward" | "back" | null>(null);
  const [local, setLocal] = useState<LocalServerStatus>();
  const [checkingLocal, setCheckingLocal] = useState(true);
  const [localBusy, setLocalBusy] = useState(false);
  const [localError, setLocalError] = useState("");
  const [installStep, setInstallStep] = useState<LocalInstallStep>();

  const [link, setLink] = useState(() => pendingPairLink?.link ?? "");
  const [clipLink, setClipLink] = useState<SafePairLink>();
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [remoteError, setRemoteError] = useState("");
  /** Why each address failed, beside it while the error shows. */
  const [tried, setTried] = useState<ReturnType<typeof pairingAttempts>>([]);
  const [fromExternal, setFromExternal] = useState(Boolean(pendingPairLink));
  /** Paste was pressed with no pairing link on the clipboard. */
  const [pasteEmpty, setPasteEmpty] = useState(false);
  const [cliOpen, setCliOpen] = useState(false);
  const remoteInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (step === "remote" && !link.trim()) remoteInputRef.current?.focus();
  }, [step, link]);

  const refreshLocal = useCallback(async () => {
    setCheckingLocal(true);
    try {
      setLocal(await client.localStatus());
    } catch (reason) {
      setLocalError(pairingErrorMessage(reason, t));
    } finally {
      setCheckingLocal(false);
    }
  }, [client, t]);

  const checkClipboard = useCallback(async () => {
    const found = await client.readPairingClipboard().catch(() => undefined);
    setClipLink(found);
  }, [client]);

  // The page after this one, so the button doesn't wait for its code.
  useEffect(() => {
    void loadSetup().catch(() => undefined);
  }, []);

  useEffect(() => {
    void refreshLocal();
    void checkClipboard();
  }, [refreshLocal, checkClipboard]);

  // The service may start or stop meanwhile (removed in Settings just before this screen, started from a terminal).
  useEffect(() => {
    if (localBusy) return;
    const timer = setInterval(() => {
      void client
        .localStatus()
        .then(setLocal)
        .catch(() => undefined);
    }, 4000);
    return () => clearInterval(timer);
  }, [client, localBusy]);

  useEffect(() => {
    if (!pendingPairLink) return;
    setLink(pendingPairLink.link);
    setRemoteError("");
    setTried([]);
    setFromExternal(true);
    setNavDir("forward");
    setStep("remote");
  }, [pendingPairLink]);

  // Refresh clipboard hint when user switches back to this window on the remote step.
  useEffect(() => {
    const onFocus = () => {
      if (step === "remote" || step === "choose") void checkClipboard();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [step, checkClipboard]);

  const parsedLink = useMemo(() => parseClientPairingLink(link), [link]);
  const invalidDraft = Boolean(link.trim()) && !parsedLink;

  const connectLocal = async () => {
    setLocalBusy(true);
    setLocalError("");
    onHostStep(step !== "choose");
    try {
      await client.localConnect();
    } catch (reason) {
      setLocalError(pairingErrorMessage(reason, t));
      void refreshLocal();
    } finally {
      setLocalBusy(false);
    }
  };

  // Sets up the server inside the app, then pairs with it like a running one.
  const installLocal = async () => {
    setLocalBusy(true);
    setLocalError("");
    setInstallStep("copying");
    onHostStep(true);
    try {
      await client.localInstall(setInstallStep);
      setInstallStep(undefined);
      await client.localConnect();
    } catch (reason) {
      setLocalError(pairingErrorMessage(reason, t));
      void refreshLocal();
    } finally {
      setInstallStep(undefined);
      setLocalBusy(false);
    }
  };

  const submitRemote = async () => {
    if (!parsedLink) return;
    setRemoteBusy(true);
    onHostStep(true);
    setRemoteError("");
    try {
      await client.pair(parsedLink.link);
    } catch (reason) {
      setRemoteError(pairingErrorMessage(reason, t));
      setTried(pairingAttempts(reason));
    } finally {
      setRemoteBusy(false);
    }
  };

  const pasteLink = async () => {
    const found = await client.readPairingClipboard().catch(() => undefined);
    setClipLink(found);
    setPasteEmpty(!found);
    if (!found) return;
    setLink(found.link);
    setRemoteError("");
    setTried([]);
  };

  const goBack = useCallback(() => {
    if (fromExternal) {
      client.consumePairLink();
      setFromExternal(false);
    }
    setLocalError("");
    setPasteEmpty(false);
    setNavDir("back");
    setStep("choose");
  }, [client, fromExternal]);

  useEffect(() => {
    if (step === "choose") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229 || localBusy || remoteBusy) return;
      e.preventDefault();
      goBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step, localBusy, remoteBusy, goBack]);

  const showNetworkTip =
    Boolean(remoteError) && tried.some((a) => a.why === "pair.tried.unreachable" || a.why === "pair.tried.timeout" || a.why === "pair.tried.notFound");
  // This Mac's service, said once under the two ways in when there is something to say.
  // A running service says nothing: the button goes straight in.
  const localNote = local?.running ? null : local?.waitingMount ? (
    t("onboarding.localWaitingMountShort", { mount: local.waitingMount })
  ) : local?.launchdInstalled ? (
    <StatusText tone="warn">{t("onboarding.localNotReady")}</StatusText>
  ) : null;
  const stepAnim = navDir === "forward" ? styles.paneForward : navDir === "back" ? styles.paneBack : null;

  // The menu path is a shade darker: it is what to look for on the host.
  const [pathBefore, pathAfter] = t("onboarding.remoteHow2", { path: "\u0000" }).split("\u0000");
  const howTo = [
    { id: "open", text: t("onboarding.remoteHow1") },
    {
      id: "path",
      text: (
        <>
          {pathBefore}
          <span {...stylex.props(styles.menuPath)}>{t("onboarding.remotePairPath")}</span>
          {pathAfter}
        </>
      ),
    },
    { id: "paste", text: t("onboarding.remoteHow3") },
  ];
  const [cliBefore, cliAfter] = t("onboarding.remoteCliHint", { command: "\u0000" }).split("\u0000");

  // Said once, before the server is installed: the install button is the consent, so what it means sits over it.
  const accessFact = (
    <Fact icon={IconShield} title={t("onboarding.localAccessTitle")}>
      {t("onboarding.localAccessNote")}{" "}
      <a href={SECURITY_URL} target="_blank" rel="noopener noreferrer" {...stylex.props(styles.factLink)}>
        {t("onboarding.localAccessLink")}
      </a>
    </Fact>
  );
  const dataFact = (
    <Fact icon={IconStorage} title={t("onboarding.localDataTitle")}>
      {t("onboarding.localDataNote")}
    </Fact>
  );

  return (
    <OnboardingShell
      shotId="ob-card"
      onBack={step === "choose" ? undefined : goBack}
      backDisabled={localBusy || remoteBusy}
      mark={<GookoFace />}
      stage={step === "choose" ? undefined : { at: 1, of: 3 }}
      preview={step === "choose" ? undefined : { remote: step === "remote", host: localBusy || remoteBusy ? "busy" : "pending", account: "pending" }}
    >
      {step === "choose" ? (
        <OnboardingHead title={t("onboarding.title")} tagline={t("onboarding.tagline")} />
      ) : step === "local" ? (
        <OnboardingHead
          title={t("onboarding.localStepTitle")}
          subtitle={local?.canInstall && !local.launchdInstalled ? t("onboarding.localStepHint") : undefined}
        />
      ) : (
        <OnboardingHead
          title={t(parsedLink ? "onboarding.confirmTitle" : "onboarding.remoteTitle")}
          subtitle={t(parsedLink ? "onboarding.confirmFingerprintHint" : "onboarding.remoteHostNote")}
        />
      )}

      {PAIR_STATUS[status] && (
        <div {...stylex.props(styles.alert)} role="alert">
          <Icon icon={IconExclamationTriangle} size={15} className={stylex.props(styles.alertIcon).className} />
          <span>{t(PAIR_STATUS[status]!)}</span>
        </div>
      )}

      {step === "choose" && (
        <div key="choose" {...stylex.props(styles.choices, stepAnim)}>
          {/* One way in for a first-time person; the line under it is for who already has Gooko on another computer. */}
          <div {...stylex.props(styles.actions)}>
            <Button
              data-shot="ob-choice"
              xstyle={styles.cta}
              loading={localBusy}
              onClick={() => {
                if (local?.running) void connectLocal();
                else {
                  setLocalError("");
                  setNavDir("forward");
                  setStep("local");
                }
              }}
            >
              {t("onboarding.localTitle")}
            </Button>
          </div>
          {(localNote || clipLink) && (
            <p {...stylex.props(styles.choiceNote)}>
              {localNote}
              {localNote && clipLink && <span aria-hidden="true"> · </span>}
              {clipLink && <StatusText tone="ok">{t("onboarding.clipboardDetectedBadge")}</StatusText>}
            </p>
          )}
          <p {...stylex.props(styles.otherWay)}>
            {t("onboarding.remoteChoiceLead")}
            <button
              type="button"
              data-shot="ob-choice"
              {...stylex.props(styles.otherWayLink)}
              disabled={localBusy}
              onClick={() => {
                setRemoteError("");
                setTried([]);
                setNavDir("forward");
                setStep("remote");
              }}
            >
              {t("onboarding.remoteChoice")}
            </button>
          </p>

          {localError && (
            <div {...stylex.props(styles.alert)} role="alert">
              <Icon icon={IconExclamationTriangle} size={15} className={stylex.props(styles.alertIcon).className} />
              <span>{localError}</span>
            </div>
          )}
        </div>
      )}

      {step === "local" && (
        <div key="local" {...stylex.props(styles.pane, stepAnim)}>
          {checkingLocal && !local ? (
            <div {...stylex.props(styles.checking)}>
              <Spinner size={14} />
              <span>{t("onboarding.localChecking")}</span>
            </div>
          ) : !local && localError ? (
            <div {...stylex.props(styles.statusPanel)}>
              <div {...stylex.props(styles.alert)} role="alert">
                <Icon icon={IconExclamationTriangle} size={15} className={stylex.props(styles.alertIcon).className} />
                <span>{localError}</span>
              </div>
              <div data-shot="ob-actions" {...stylex.props(styles.actions)}>
                <Button
                  variant="secondary"
                  xstyle={styles.cta}
                  icon={<Icon icon={IconArrowRotateClockwise} size={14} />}
                  loading={checkingLocal}
                  onClick={() => {
                    setLocalError("");
                    void refreshLocal();
                  }}
                >
                  {t("onboarding.recheck")}
                </Button>
              </div>
            </div>
          ) : local?.running ? (
            <div {...stylex.props(styles.statusPanel)}>
              <div {...stylex.props(styles.statusRow)}>
                <StatusText tone="ok">{t("onboarding.localRunningDesc")}</StatusText>
              </div>
              <div data-shot="ob-actions" {...stylex.props(styles.actions)}>
                <Button xstyle={styles.cta} loading={localBusy} onClick={() => void connectLocal()}>
                  {localBusy ? t("pair.busy") : t("onboarding.localConnect")}
                </Button>
                <Button
                  variant="ghost"
                  xstyle={styles.cta}
                  icon={<Icon icon={IconArrowRotateClockwise} size={14} />}
                  disabled={checkingLocal || localBusy}
                  onClick={() => {
                    setLocalError("");
                    void refreshLocal();
                  }}
                >
                  {t("session.refresh")}
                </Button>
              </div>
            </div>
          ) : local?.launchdInstalled ? (
            <div {...stylex.props(styles.statusPanel)}>
              <div {...stylex.props(styles.statusRow)}>
                <Badge tone="warning" dot size="md">
                  {t("onboarding.localNotReady")}
                </Badge>
              </div>
              {local.waitingMount ? (
                <div {...stylex.props(styles.mountNote)}>
                  <Icon icon={IconStorage} size={15} className={stylex.props(styles.mountNoteIcon).className} />
                  <span>{t("onboarding.localWaitingMount", { mount: local.waitingMount })}</span>
                </div>
              ) : (
                <p {...stylex.props(styles.desc)}>{t(local.recentLog ? "onboarding.localNotReadyHint" : "onboarding.localNotReadyNoLogHint")}</p>
              )}
              {local.recentLog && <CodeBlock code={local.recentLog} wrap maxHeight={180} />}
              <div data-shot="ob-actions" {...stylex.props(styles.actions)}>
                <Button
                  variant="secondary"
                  xstyle={styles.cta}
                  icon={<Icon icon={IconArrowRotateClockwise} size={14} />}
                  loading={checkingLocal}
                  disabled={localBusy}
                  onClick={() => {
                    setLocalError("");
                    void refreshLocal();
                  }}
                >
                  {t("onboarding.recheck")}
                </Button>
                {local.canInstall && local.install === "app" && (
                  <Button variant="ghost" xstyle={styles.cta} loading={localBusy} onClick={() => void installLocal()}>
                    {installStep ? t(`onboarding.localStep.${installStep}`) : t("onboarding.localReinstall")}
                  </Button>
                )}
              </div>
            </div>
          ) : local?.canInstall ? (
            <div {...stylex.props(styles.statusPanel)}>
              <ul {...stylex.props(styles.facts)}>
                <Fact icon={IconArrowsRepeat} title={t("onboarding.localInstallAppTitle")}>
                  {t("onboarding.localInstallAppHint")}
                </Fact>
                {accessFact}
                {dataFact}
              </ul>
              <div data-shot="ob-actions" {...stylex.props(styles.actions)}>
                <Button xstyle={styles.cta} loading={localBusy} onClick={() => void installLocal()}>
                  {installStep ? t(`onboarding.localStep.${installStep}`) : t("onboarding.localInstall")}
                </Button>
              </div>
            </div>
          ) : (
            <div {...stylex.props(styles.statusPanel)}>
              <p {...stylex.props(styles.desc)}>{t("onboarding.localInstallHint")}</p>
              <CodeBlock code={INSTALL_CMD} language="bash" />
              <ul {...stylex.props(styles.facts)}>
                {accessFact}
                {dataFact}
              </ul>
              <div data-shot="ob-actions" {...stylex.props(styles.actions)}>
                <Button
                  variant="secondary"
                  xstyle={styles.cta}
                  icon={<Icon icon={IconArrowRotateClockwise} size={14} />}
                  loading={checkingLocal}
                  onClick={() => {
                    setLocalError("");
                    void refreshLocal();
                  }}
                >
                  {t("onboarding.recheck")}
                </Button>
              </div>
            </div>
          )}
          {local && localError && (
            <div {...stylex.props(styles.alert)} role="alert">
              <Icon icon={IconExclamationTriangle} size={15} className={stylex.props(styles.alertIcon).className} />
              <span>{localError}</span>
            </div>
          )}
        </div>
      )}

      {step === "remote" && (
        <div key="remote" {...stylex.props(styles.pane, stepAnim)}>
          {!parsedLink ? (
            <div key="paste" {...stylex.props(styles.pane)}>
              <ol {...stylex.props(styles.howTo)}>
                {howTo.map((item, i) => (
                  <li key={item.id} {...stylex.props(styles.how)}>
                    <span {...stylex.props(styles.howNumber)} aria-hidden="true">
                      {i + 1}
                    </span>
                    <span>{item.text}</span>
                  </li>
                ))}
              </ol>

              <div {...stylex.props(styles.linkRow)}>
                <TextField
                  ref={remoteInputRef}
                  size="lg"
                  xstyle={styles.linkField}
                  value={link}
                  onChange={(e) => {
                    setLink(e.target.value);
                    setPasteEmpty(false);
                    setRemoteError("");
                    setTried([]);
                    if (fromExternal) {
                      client.consumePairLink();
                      setFromExternal(false);
                    }
                  }}
                  clearable
                  onClear={() => {
                    setLink("");
                    setRemoteError("");
                    setTried([]);
                  }}
                  spellCheck={false}
                  placeholder={t("pair.placeholder")}
                  aria-label={t("onboarding.remoteHow3")}
                  inputXstyle={sharedStyles.mono}
                  hint={clipLink ? <StatusText tone="ok">{t("onboarding.clipboardFound")}</StatusText> : undefined}
                  error={invalidDraft ? t("pair.badLink") : pasteEmpty ? t("onboarding.remotePasteEmpty") : undefined}
                />
                <Button variant={clipLink ? "primary" : "secondary"} xstyle={styles.linkPaste} onClick={() => void pasteLink()}>
                  {t("onboarding.remotePaste")}
                </Button>
              </div>

              {/* No device paired yet: pair from the host Mac's own app, or, on a host without the app, from its checkout.
                  Folded: most people never need it. It hangs from the column, so opening it moves nothing. */}
              <div {...stylex.props(styles.remoteGuide)}>
                <button
                  type="button"
                  aria-expanded={cliOpen}
                  aria-controls="ob-remote-cli"
                  {...stylex.props(styles.devFoldToggle)}
                  onClick={() => setCliOpen((open) => !open)}
                >
                  {t("onboarding.remoteCliTitle")}
                  <Icon
                    icon={IconChevronRightMedium}
                    size={12}
                    className={stylex.props(styles.devFoldChevron, cliOpen && styles.devFoldChevronOpen).className}
                  />
                </button>
                <div {...stylex.props(shellStyles.hang)}>
                  <div id="ob-remote-cli" inert={!cliOpen} {...stylex.props(styles.fold, cliOpen && styles.foldOpen)}>
                    <p {...stylex.props(styles.remoteGuideParagraph)}>
                      {cliBefore}
                      {/* biome-ignore lint/plugin: a command, not interface text */}
                      <code {...stylex.props(styles.remoteGuideCode)}>node src/cli.ts pair</code>
                      {cliAfter}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div key="verify" {...stylex.props(styles.pane, styles.paneForward)}>
              {fromExternal && (
                <div {...stylex.props(styles.banner, styles.infoBanner)}>
                  <Icon icon={IconChainLink1} size={14} />
                  <span>{t("onboarding.externalLinkNotice")}</span>
                </div>
              )}

              <dl {...stylex.props(styles.confirmBox)}>
                <div {...stylex.props(styles.confirmRow)}>
                  <dt {...stylex.props(styles.confirmLabel)}>{t("onboarding.confirmAddresses")}</dt>
                  <dd {...stylex.props(styles.confirmValue)}>
                    {parsedLink.urls.map((url) => {
                      const why = remoteError ? tried.find((a) => a.url === url)?.why : undefined;
                      return (
                        <span key={url} {...stylex.props(styles.urlTried)}>
                          <code {...stylex.props(sharedStyles.mono, styles.confirmCode)}>{url}</code>
                          {why && <span {...stylex.props(styles.urlWhy)}>{t(why)}</span>}
                        </span>
                      );
                    })}
                  </dd>
                </div>
                <div {...stylex.props(styles.confirmRow, styles.confirmRowRule)}>
                  <dt {...stylex.props(styles.confirmLabel)}>{t("onboarding.confirmFingerprint")}</dt>
                  <dd {...stylex.props(styles.confirmValue)}>
                    <code {...stylex.props(sharedStyles.mono, styles.confirmCode)} title={parsedLink.fp}>
                      {shortFingerprint(parsedLink.fp)}
                    </code>
                  </dd>
                </div>
              </dl>

              {remoteError && (
                <div {...stylex.props(styles.alert)} role="alert">
                  <Icon icon={IconExclamationTriangle} size={15} className={stylex.props(styles.alertIcon).className} />
                  <span>{remoteError}</span>
                </div>
              )}
              {showNetworkTip && <p {...stylex.props(styles.networkTip)}>{t("onboarding.remoteTailscaleTip")}</p>}

              <div data-shot="ob-actions" {...stylex.props(styles.actions)}>
                <Button autoFocus xstyle={styles.cta} loading={remoteBusy} onClick={() => void submitRemote()}>
                  {remoteBusy ? t("pair.busy") : t("onboarding.confirmConnect")}
                </Button>
                <Button
                  variant="ghost"
                  xstyle={styles.cta}
                  disabled={remoteBusy}
                  onClick={() => {
                    setLink("");
                    setRemoteError("");
                    setTried([]);
                    if (fromExternal) {
                      client.consumePairLink();
                      setFromExternal(false);
                    }
                  }}
                >
                  {t("onboarding.changeLink")}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </OnboardingShell>
  );
}

/** One thing installing means, in a word and a sentence. */
function Fact({ icon, title, children }: { icon: Parameters<typeof Icon>[0]["icon"]; title: string; children: ReactNode }) {
  return (
    <li {...stylex.props(styles.fact)}>
      <span {...stylex.props(styles.factIcon)} aria-hidden="true">
        <Icon icon={icon} size={16} />
      </span>
      <span {...stylex.props(styles.factText)}>
        <span {...stylex.props(styles.factTitle)}>{title}</span>
        <span {...stylex.props(styles.factNote)}>{children}</span>
      </span>
    </li>
  );
}
