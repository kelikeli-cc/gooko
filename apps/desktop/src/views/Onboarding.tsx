// First-run and re-pairing screen: choose Local (host Mac) or Remote (connect to another host Mac), inspect local service
// health without auto-restarting, and always confirm addresses & fingerprint before redeeming a remote pairing link.

import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Avatar } from "@/components/ui/Avatar";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { CodeBlock } from "@/components/ui/CodeBlock";
import { Spinner } from "@/components/ui/Spinner";
import { TextArea } from "@/components/ui/TextArea";
import {
  IconArrowRotateClockwise,
  IconChainLink1,
  IconChevronLeftMedium,
  IconChevronRightMedium,
  IconClipboard,
  IconExclamationTriangle,
  IconImac,
  IconMacbook,
  IconShield,
  IconStorage,
} from "@/icons/central";
import { choiceHoverMarker } from "@/theme/markers.stylex";
import { sharedStyles } from "@/theme/shared.styles";
import gookoAvatarUrl from "../assets/gooko-avatar.svg";
import type { ConnectionStatus, GookoClient, LocalInstallStep, LocalServerStatus, SafePairLink } from "../client.ts";
import { LanguageSelect } from "../components/LanguageSelect.tsx";
import { type PlainMessageKey, useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { pairingAttempts, pairingErrorMessage, parseClientPairingLink, shortFingerprint } from "../pairing.ts";
import { styles } from "./Onboarding.styles.ts";

type Step = "choose" | "local" | "remote";

const PAIR_STATUS: Partial<Record<ConnectionStatus, PlainMessageKey>> = {
  revoked: "status.revoked",
  unauthorized: "status.unauthorized",
  fingerprint: "pair.fingerprint",
};

const INSTALL_CMD = "scripts/launchd.sh install";
const SECURITY_URL = "https://github.com/yikZero/gooko/blob/main/SECURITY.md";

export function Onboarding({ client, status, pendingPairLink }: { client: GookoClient; status: ConnectionStatus; pendingPairLink?: SafePairLink }) {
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
  const remoteInputRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (step === "remote" && !link.trim()) remoteInputRef.current?.focus();
  }, [step, link]);

  const refreshLocal = useCallback(async () => {
    setCheckingLocal(true);
    try {
      setLocal(await client.localStatus());
    } finally {
      setCheckingLocal(false);
    }
  }, [client]);

  const checkClipboard = useCallback(async () => {
    const found = await client.readPairingClipboard().catch(() => undefined);
    setClipLink(found);
  }, [client]);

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

  const goBack = () => {
    if (fromExternal) {
      client.consumePairLink();
      setFromExternal(false);
    }
    setNavDir("back");
    setStep("choose");
  };

  useEffect(() => {
    if (step === "choose") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229 || localBusy || remoteBusy) return;
      e.preventDefault();
      if (fromExternal) {
        client.consumePairLink();
        setFromExternal(false);
      }
      setNavDir("back");
      setStep("choose");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step, localBusy, remoteBusy, fromExternal, client]);

  const showNetworkTip =
    Boolean(remoteError) && tried.some((a) => a.why === "pair.tried.unreachable" || a.why === "pair.tried.timeout" || a.why === "pair.tried.notFound");
  const stepAnim = navDir === "forward" ? styles.paneForward : navDir === "back" ? styles.paneBack : null;

  const [cliBefore, cliAfter] = t("onboarding.remoteCliHint", { command: "\u0000" }).split("\u0000");

  // Said once, before the server is installed: the install button is the consent, so this sits beside it.
  const accessNote = (
    <p {...stylex.props(styles.accessNote)}>
      {t("onboarding.localAccessNote")}{" "}
      <a href={SECURITY_URL} target="_blank" rel="noopener noreferrer" {...stylex.props(styles.accessLink)}>
        {t("onboarding.localAccessLink")}
      </a>
    </p>
  );

  return (
    <div {...stylex.props(styles.page)}>
      <div {...stylex.props(styles.langCorner)}>
        <LanguageSelect size="sm" xstyle={styles.langSelect} />
      </div>
      <div data-shot="ob-card" {...stylex.props(styles.card)}>
        {step === "choose" ? (
          <div {...stylex.props(styles.head)}>
            <Avatar name="Gooko" seed="gooko" shape="square" size={48} src={gookoAvatarUrl} aria-hidden="true" />
            <div {...stylex.props(styles.titleGroup)}>
              <h1 {...stylex.props(styles.title)}>{t("onboarding.title")}</h1>
              <p {...stylex.props(styles.subtitle)}>{t("onboarding.subtitle")}</p>
            </div>
          </div>
        ) : (
          <div {...stylex.props(styles.stepHead)}>
            <button type="button" {...stylex.props(styles.back)} disabled={localBusy || remoteBusy} onClick={goBack}>
              <Icon icon={IconChevronLeftMedium} size={14} />
              {t("settings.back")}
            </button>
            <div {...stylex.props(styles.titleGroup)}>
              <h1 {...stylex.props(styles.title)}>{step === "local" ? t("onboarding.localTitle") : t("onboarding.remoteTitle")}</h1>
            </div>
          </div>
        )}

        {PAIR_STATUS[status] && (
          <div {...stylex.props(styles.alert)} role="alert">
            <Icon icon={IconExclamationTriangle} size={15} className={stylex.props(styles.alertIcon).className} />
            <span>{t(PAIR_STATUS[status]!)}</span>
          </div>
        )}

        {step === "choose" && (
          <div key="choose" {...stylex.props(styles.choices, stepAnim)}>
            <button
              type="button"
              data-shot="ob-choice"
              {...stylex.props(styles.choice, !localBusy && styles.choiceInteractive, !localBusy && choiceHoverMarker)}
              onClick={() => {
                if (local?.running) void connectLocal();
                else {
                  setNavDir("forward");
                  setStep("local");
                }
              }}
              disabled={localBusy}
            >
              <span {...stylex.props(styles.choiceIcon)}>
                <Icon icon={IconImac} size={18} />
              </span>
              <span {...stylex.props(styles.choiceBody)}>
                <span {...stylex.props(styles.choiceTop)}>
                  <b {...stylex.props(styles.choiceTitle)}>{t("onboarding.localTitle")}</b>
                  {checkingLocal ? (
                    <StatusText dot={false}>{t("onboarding.localChecking")}</StatusText>
                  ) : local?.running ? (
                    <StatusText tone="ok">{t("onboarding.localRunning")}</StatusText>
                  ) : local?.launchdInstalled ? (
                    <Badge tone="warning" dot>
                      {t("onboarding.localNotReady")}
                    </Badge>
                  ) : (
                    <StatusText dot={false}>{t("onboarding.localNotInstalled")}</StatusText>
                  )}
                </span>
                <small {...stylex.props(styles.choiceDesc)}>
                  {local?.running
                    ? t("onboarding.localRunningDesc")
                    : local?.waitingMount
                      ? t("onboarding.localWaitingMountShort", { mount: local.waitingMount })
                      : t("onboarding.localDesc")}
                </small>
              </span>
              <span {...stylex.props(styles.choiceArrow)} aria-hidden="true">
                {localBusy ? <Spinner size={14} /> : <Icon icon={IconChevronRightMedium} size={15} />}
              </span>
            </button>

            <button
              type="button"
              data-shot="ob-choice"
              {...stylex.props(styles.choice, styles.choiceInteractive, choiceHoverMarker)}
              onClick={() => {
                setRemoteError("");
                setTried([]);
                setNavDir("forward");
                setStep("remote");
              }}
            >
              <span {...stylex.props(styles.choiceIcon)}>
                <Icon icon={IconMacbook} size={18} />
              </span>
              <span {...stylex.props(styles.choiceBody)}>
                <span {...stylex.props(styles.choiceTop)}>
                  <b {...stylex.props(styles.choiceTitle)}>{t("onboarding.remoteTitle")}</b>
                  {clipLink && <StatusText tone="ok">{t("onboarding.clipboardDetectedBadge")}</StatusText>}
                </span>
                <small {...stylex.props(styles.choiceDesc)}>{t("onboarding.remoteDesc")}</small>
              </span>
              <span {...stylex.props(styles.choiceArrow)} aria-hidden="true">
                <Icon icon={IconChevronRightMedium} size={15} />
              </span>
            </button>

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
            ) : local?.running ? (
              <div {...stylex.props(styles.statusPanel)}>
                <div {...stylex.props(styles.statusRow)}>
                  <StatusText tone="ok">{t("onboarding.localRunning")}</StatusText>
                </div>
                <div data-shot="ob-actions" {...stylex.props(styles.actions)}>
                  <Button
                    variant="secondary"
                    icon={<Icon icon={IconArrowRotateClockwise} size={14} />}
                    disabled={checkingLocal || localBusy}
                    onClick={() => {
                      setLocalError("");
                      void refreshLocal();
                    }}
                  >
                    {t("session.refresh")}
                  </Button>
                  <Button loading={localBusy} onClick={() => void connectLocal()}>
                    {localBusy ? t("pair.busy") : t("onboarding.localConnect")}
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
                  <p {...stylex.props(styles.desc)}>{t("onboarding.localNotReadyHint")}</p>
                )}
                {local.recentLog && <CodeBlock code={local.recentLog} wrap maxHeight={180} />}
                <div data-shot="ob-actions" {...stylex.props(styles.actions)}>
                  <Button
                    variant="secondary"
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
                    <Button variant="secondary" loading={localBusy} onClick={() => void installLocal()}>
                      {installStep ? t(`onboarding.localStep.${installStep}`) : t("onboarding.localReinstall")}
                    </Button>
                  )}
                </div>
              </div>
            ) : local?.canInstall ? (
              <div {...stylex.props(styles.statusPanel)}>
                <p {...stylex.props(styles.desc)}>{t("onboarding.localInstallAppHint")}</p>
                {accessNote}
                <div data-shot="ob-actions" {...stylex.props(styles.actions)}>
                  <Button loading={localBusy} onClick={() => void installLocal()}>
                    {installStep ? t(`onboarding.localStep.${installStep}`) : t("onboarding.localInstall")}
                  </Button>
                </div>
              </div>
            ) : (
              <div {...stylex.props(styles.statusPanel)}>
                <p {...stylex.props(styles.desc)}>{t("onboarding.localInstallHint")}</p>
                <CodeBlock code={INSTALL_CMD} language="bash" />
                {accessNote}
                <div data-shot="ob-actions" {...stylex.props(styles.actions)}>
                  <Button
                    variant="secondary"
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
            {localError && <p {...stylex.props(sharedStyles.note, sharedStyles.noteError)}>{localError}</p>}
          </div>
        )}

        {step === "remote" && (
          <div key="remote" {...stylex.props(styles.pane, stepAnim)}>
            <p {...stylex.props(styles.desc)}>{t("onboarding.remoteHostNote")}</p>

            <ol {...stylex.props(styles.remoteSteps)}>
              <li {...stylex.props(styles.remoteStep)}>
                <span {...stylex.props(styles.remoteNum)} aria-hidden="true">
                  1
                </span>
                <span>{t("onboarding.remoteStep1")}</span>
              </li>
              <li {...stylex.props(styles.remoteStep)}>
                <span {...stylex.props(styles.remoteNum)} aria-hidden="true">
                  2
                </span>
                <span>{t("onboarding.remoteStep2")}</span>
              </li>
              <li {...stylex.props(styles.remoteStep)}>
                <span {...stylex.props(styles.remoteNum)} aria-hidden="true">
                  3
                </span>
                <span>{t("onboarding.remoteStep3")}</span>
              </li>
            </ol>

            {fromExternal && parsedLink && (
              <div {...stylex.props(styles.banner, styles.infoBanner)}>
                <Icon icon={IconChainLink1} size={14} />
                <span>{t("onboarding.externalLinkNotice")}</span>
              </div>
            )}

            {!link.trim() && clipLink && (
              <div {...stylex.props(styles.banner)}>
                <span {...stylex.props(styles.clipText)}>
                  <Icon icon={IconClipboard} size={14} />
                  <span>{t("onboarding.clipboardFound")}</span>
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setLink(clipLink.link);
                    setRemoteError("");
                  }}
                >
                  {t("onboarding.clipboardFill")}
                </Button>
              </div>
            )}

            <TextArea
              ref={remoteInputRef}
              value={link}
              onChange={(e) => {
                setLink(e.target.value);
                setRemoteError("");
                if (fromExternal) {
                  client.consumePairLink();
                  setFromExternal(false);
                }
              }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && parsedLink && !remoteBusy) {
                  e.preventDefault();
                  void submitRemote();
                }
              }}
              minRows={3}
              maxRows={5}
              placeholder={t("pair.placeholder")}
              aria-label={t("pair.placeholder")}
              inputXstyle={sharedStyles.mono}
              error={remoteError || (invalidDraft ? t("pair.badLink") : undefined)}
            />

            <div {...stylex.props(styles.confirmFold, Boolean(parsedLink) && styles.confirmFoldOpen)} aria-hidden={!parsedLink || undefined}>
              <div {...stylex.props(styles.confirmFoldInner)}>
                {parsedLink && (
                  <div {...stylex.props(styles.confirmBox)}>
                    <div {...stylex.props(styles.confirmHead)}>
                      <Icon icon={IconShield} size={14} className={stylex.props(styles.confirmHeadIcon).className} />
                      <span>{t("onboarding.confirmTitle")}</span>
                    </div>
                    <div {...stylex.props(styles.confirmRow)}>
                      <span {...stylex.props(styles.confirmLabel)}>{t("onboarding.confirmAddresses")}</span>
                      <div {...stylex.props(styles.urlList)}>
                        {parsedLink.urls.map((url) => {
                          const why = remoteError ? tried.find((a) => a.url === url)?.why : undefined;
                          return (
                            <span key={url} {...stylex.props(styles.urlTried)}>
                              <code {...stylex.props(sharedStyles.mono, styles.urlChip)}>{url}</code>
                              {why && <span {...stylex.props(styles.urlWhy)}>{t(why)}</span>}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                    <div {...stylex.props(styles.confirmRow)}>
                      <span {...stylex.props(styles.confirmLabel)}>{t("onboarding.confirmFingerprint")}</span>
                      <code {...stylex.props(sharedStyles.mono, styles.confirmFp)} title={parsedLink.fp}>
                        {shortFingerprint(parsedLink.fp)}
                      </code>
                      <p {...stylex.props(styles.confirmNote)}>{t("onboarding.confirmFingerprintHint")}</p>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {showNetworkTip && <p {...stylex.props(styles.networkTip)}>{t("onboarding.remoteTailscaleTip")}</p>}

            <div data-shot="ob-actions" {...stylex.props(styles.actions)}>
              {parsedLink && (
                <Button
                  variant="secondary"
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
                  {t("common.clear")}
                </Button>
              )}
              <Button loading={remoteBusy} disabled={!parsedLink} onClick={() => void submitRemote()}>
                {remoteBusy ? t("pair.busy") : t("onboarding.confirmConnect")}
              </Button>
            </div>

            <div {...stylex.props(styles.remoteGuide)}>
              {/* No device paired yet: pair from the host Mac's own app, or, on a host without the app, from its checkout. Folded: most people never need it. */}
              <details {...stylex.props(styles.devFold)}>
                <summary {...stylex.props(styles.devFoldSummary)}>{t("onboarding.remoteCliTitle")}</summary>
                <p {...stylex.props(styles.remoteGuideParagraph)}>
                  {cliBefore}
                  {/* biome-ignore lint/plugin: a command, not interface text */}
                  <code {...stylex.props(styles.remoteGuideCode)}>node src/cli.ts pair</code>
                  {cliAfter}
                </p>
              </details>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
