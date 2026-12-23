// Signing in to a model provider (`model_auth`): pick a provider and a way in, then answer what the provider asks —
// open a page, enter a device code, paste an API key or the browser's final address. The server runs Pi's login; this
// dialog polls it and sends the answers.

import * as stylex from "@stylexjs/stylex";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Spinner } from "@/components/ui/Spinner";
import { TextField } from "@/components/ui/TextField";
import { IconCheckCircle2, IconChevronRightMedium, IconSquareArrowTopRight } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { colors, radii, shadows } from "@/theme/tokens.stylex";
import gookoAvatarUrl from "../../assets/gooko-avatar.svg";
import type { GookoClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { IntegrationPicker, type ProviderChoice } from "./IntegrationPicker.tsx";
import { type ModelAuthList, type ModelLoginView, type ModelProvider, planName } from "./modelAuthTypes.ts";
import { settingsStyles } from "./settings.styles.ts";
import { useHasOtherPeople } from "./useHasOtherPeople.ts";

type Method = "oauth" | "api_key";
const terminal = (state: ModelLoginView["state"]) => state === "done" || state === "error" || state === "cancelled";
const openPage = (url: string) => window.open(url, "_blank", "noopener,noreferrer");
/** Where a provider hands out API keys, for the ones people use most. */
const KEY_PAGES: Record<string, string> = {
  anthropic: "https://console.anthropic.com/settings/keys",
  openai: "https://platform.openai.com/api-keys",
  google: "https://aistudio.google.com/apikey",
  openrouter: "https://openrouter.ai/settings/keys",
  deepseek: "https://platform.deepseek.com/api_keys",
  mistral: "https://console.mistral.ai/api-keys",
  groq: "https://console.groq.com/keys",
  xai: "https://console.x.ai",
};
const FORM_ID = "model-auth-answer-form";
/** The site of a device-code page, for the text: the button opens the whole address (its query holds the code). */
const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};
/** The dialog keeps one width through its steps, wide enough for the provider list beside the picked one. */
const WIDTH = 600;
/** The page sends the browser back to a port on the host: a browser elsewhere ends on an address that does not open. */
const loopbackReturn = (authUrl: string | undefined) => {
  try {
    const back = new URL(new URL(authUrl ?? "").searchParams.get("redirect_uri") ?? "");
    return back.hostname === "localhost" || back.hostname === "127.0.0.1";
  } catch {
    return false;
  }
};

export function ModelLoginDialog({
  client,
  providers,
  initial,
  startWith,
  onClose,
  onSignedIn,
}: {
  client: GookoClient;
  providers: readonly ModelProvider[];
  /** This provider (sign in again): picked in the list, or its one way in started right away; none: choose one first. */
  initial?: ModelProvider;
  /** `initial`'s way in, already chosen where the dialog was opened: its sign-in starts right away. */
  startWith?: Method;
  onClose: () => void;
  onSignedIn: () => void;
}) {
  const t = useT();
  const hasOthers = useHasOtherPeople(client);
  const direct = initial && (startWith ?? (initial.oauth && initial.apiKey ? undefined : initial.oauth ? "oauth" : "api_key"));
  const [provider, setProvider] = useState<ModelProvider | undefined>(direct ? initial : undefined);
  /** The provider last picked in the list, picked again on the way back to it. */
  const [picked, setPicked] = useState(initial?.id);
  const [login, setLogin] = useState<ModelLoginView>();
  const [method, setMethod] = useState<Method>();
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const loginRef = useRef<ModelLoginView | undefined>(undefined);
  loginRef.current = login;
  const closedRef = useRef(false);
  /** Settings was told about this login's result (once, when its models are in or when closed before). */
  const toldRef = useRef(false);
  const cancel = (view: ModelLoginView | undefined) => {
    if (view && !terminal(view.state)) void client.request("model_auth", { action: "cancel", loginId: view.loginId }).catch(() => undefined);
  };
  // Closed some other way (the settings page left): the login ends on the server too. Set again on mount, as
  // StrictMode runs the cleanup once in development.
  // biome-ignore lint/correctness/useExhaustiveDependencies: on unmount only
  useEffect(() => {
    closedRef.current = false;
    return () => {
      closedRef.current = true;
      cancel(loginRef.current);
    };
  }, []);

  // Each start and each step back: a start that answers after the person went back is cancelled.
  const startRef = useRef(0);
  const start = async (target: ModelProvider, how: Method) => {
    const attempt = ++startRef.current;
    setProvider(target);
    setMethod(how);
    setBusy(true);
    setError("");
    setAnswer("");
    toldRef.current = false;
    try {
      const started = await client.request<ModelLoginView>("model_auth", { action: "start", provider: target.id, method: how });
      if (closedRef.current || attempt !== startRef.current) cancel(started);
      else setLogin(started);
    } catch (reason) {
      if (attempt === startRef.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (attempt === startRef.current) setBusy(false);
    }
  };

  // Back to the list; a login under way ends.
  const back = () => {
    startRef.current += 1;
    cancel(loginRef.current);
    setLogin(undefined);
    setBusy(false);
    setError("");
    setAnswer("");
    setProvider(undefined);
    setMethod(undefined);
  };

  const choose = (target: ModelProvider, how: Method) => {
    setPicked(target.id);
    void start(target, how);
  };
  const byId = (id: string) => providers.find((p) => p.id === id);

  // Opened on one provider with one way in, or with the way chosen: start right away.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, for the provider it opened with
  useEffect(() => {
    if (initial && direct) void start(initial, direct);
  }, []);

  const loginId = login?.loginId;
  const active = login !== undefined && !terminal(login.state);
  // Polled until the provider's model list is fetched too (`refreshing` after the credential is saved).
  const polling = active || login?.refreshing === true;
  useEffect(() => {
    if (!loginId || !polling) return;
    let live = true;
    let inFlight = false;
    const timer = setInterval(() => {
      if (inFlight) return;
      inFlight = true;
      void client
        .request<ModelLoginView>("model_auth", { action: "status", loginId })
        .then((next) => live && setLogin(next))
        // Asking failed: if the login is gone on the server (it restarted, or another login replaced it), stop asking;
        // a dropped connection is asked again. A login already done stays done.
        .catch(async (reason) => {
          const list = await client.request<ModelAuthList>("model_auth", { action: "list" }).catch(() => undefined);
          if (!live || !list || list.login?.loginId === loginId) return;
          const error = reason instanceof Error ? reason.message : String(reason);
          setLogin((prev) => prev && (prev.state === "done" ? { ...prev, refreshing: false } : { ...prev, state: "error", refreshing: false, error }));
        })
        .finally(() => {
          inFlight = false;
        });
    }, 1500);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [client, loginId, polling]);

  const signedIn = login?.state === "done";
  const settled = signedIn && !login?.refreshing;
  const tell = () => {
    if (toldRef.current) return;
    toldRef.current = true;
    onSignedIn();
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per finished login, with its models fetched
  useEffect(() => {
    if (settled) tell();
  }, [settled]);

  // Closing in the middle ends the login on the server too (one still starting, once it has started). Closed while
  // the model list is still fetched: Settings reloads now, with what there is.
  const close = () => {
    closedRef.current = true;
    cancel(loginRef.current);
    if (loginRef.current?.state === "done") tell();
    onClose();
  };

  const submit = async (event?: FormEvent, value = answer) => {
    event?.preventDefault();
    const prompt = login?.prompt;
    if (!login || !prompt || !value.trim() || busy) return;
    // An answer that comes back after the person went back is dropped.
    const attempt = startRef.current;
    setBusy(true);
    setError("");
    try {
      const next = await client.request<ModelLoginView>("model_auth", { action: "answer", loginId: login.loginId, promptId: prompt.id, value });
      if (attempt !== startRef.current) {
        // Back came too late to stop it: the sign-in is saved, so Settings still hears of it.
        if (next.state === "done") tell();
        return;
      }
      setLogin(next);
      setAnswer("");
    } catch (reason) {
      if (attempt === startRef.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (attempt === startRef.current) setBusy(false);
    }
  };

  const choices = useMemo<ProviderChoice[]>(
    () =>
      providers
        .filter((p) => p.oauth || p.apiKey)
        .sort((a, b) => Number(Boolean(b.oauth?.subscription)) - Number(Boolean(a.oauth?.subscription)) || a.name.localeCompare(b.name))
        .map((p) => {
          const plan = planName(p);
          return {
            id: p.id,
            name: p.name,
            plan: plan ?? (p.oauth?.subscription ? t("modelAuth.subscription") : p.apiKey ? t("modelAuth.withKey") : t("modelAuth.withAccount")),
            kind: p.oauth?.subscription
              ? p.apiKey
                ? t("modelAuth.planOrKey")
                : t("modelAuth.subscription")
              : p.apiKey
                ? t("modelAuth.withKey")
                : t("modelAuth.withAccount"),
            description: p.configured
              ? t(hasOthers ? "modelAuth.descSignedIn" : "modelAuth.descSignedInSolo")
              : t(hasOthers ? "modelAuth.descAvailable" : "modelAuth.descAvailableSolo", { name: p.name }),
            ways: [
              p.oauth && (plan ? t("modelAuth.wayPlan", { plan }) : (p.oauth.label ?? t("modelAuth.withAccount"))),
              p.apiKey && t("modelAuth.wayKey"),
            ].filter((way): way is string => Boolean(way)),
            connected: p.configured,
          };
        }),
    [providers, t, hasOthers],
  );

  const title = provider ? t("modelAuth.titleProvider", { name: provider.name }) : t("modelAuth.title");
  const failedLogin = login?.state === "error" || login?.state === "cancelled";
  const answering = active && login?.prompt !== undefined && login.prompt.type !== "select";
  // The browser normally finishes by itself; pasting its address is the way out when it can't.
  const fallbackPaste = answering && login?.prompt?.type === "manual_code" && loopbackReturn(login.authUrl);
  const footer = signedIn ? (
    <Button variant="primary" onClick={close}>
      {t("modelAuth.done")}
    </Button>
  ) : provider ? (
    <>
      <Button variant="ghost" xstyle={styles.back} onClick={back}>
        {t("common.back")}
      </Button>
      {((failedLogin && login) || (!login && Boolean(error))) && (
        <Button variant="primary" loading={busy} onClick={() => void start(provider, method ?? login?.method ?? (provider.oauth ? "oauth" : "api_key"))}>
          {t("modelAuth.retry")}
        </Button>
      )}
      {answering && (
        <Button type="submit" form={FORM_ID} variant={fallbackPaste ? "secondary" : "primary"} loading={busy} disabled={!answer.trim()}>
          {t("modelAuth.continue")}
        </Button>
      )}
    </>
  ) : undefined;

  const body = (() => {
    if (!provider) {
      return (
        <IntegrationPicker
          items={choices}
          appName="Gooko"
          appIcon={<img src={gookoAvatarUrl} alt="" width={44} height={44} />}
          initial={picked}
          primary={(item) => {
            const target = byId(item.id);
            const plan = target ? planName(target) : undefined;
            return {
              label: !target?.oauth
                ? t("modelAuth.addKey")
                : plan
                  ? t("modelAuth.signInWith", { name: plan })
                  : (target.oauth.label ?? t("modelAuth.withAccount")),
              onClick: () => target && choose(target, target.oauth ? "oauth" : "api_key"),
            };
          }}
          secondary={(item) => {
            const target = byId(item.id);
            return target?.oauth && target.apiKey ? { label: t("modelAuth.useKey"), onClick: () => choose(target, "api_key") } : undefined;
          }}
          text={{
            search: t("modelAuth.search"),
            connected: t("modelAuth.signedIn"),
            available: t("modelAuth.available"),
            count: (count, total) => t("modelAuth.pickerCount", { count, total }),
            move: t("modelAuth.keyMove"),
            enter: t("modelAuth.keySignIn"),
            empty: t("modelAuth.noMatch"),
          }}
        />
      );
    }
    if (!login) {
      return error ? (
        <p {...stylex.props(styles.text, settingsStyles.errorText)}>{error}</p>
      ) : (
        <p {...stylex.props(styles.text, styles.connectingRow)}>
          <Spinner size={14} />
          <span>{t("modelAuth.connecting")}</span>
        </p>
      );
    }
    if (login.state === "done") {
      return (
        <div {...stylex.props(styles.column)}>
          <div {...stylex.props(styles.done)}>
            <Icon icon={IconCheckCircle2} size={18} />
            <span>{t("modelAuth.signedInTo", { name: provider.name })}</span>
          </div>
          {login.refreshing && (
            <small {...stylex.props(settingsStyles.labelDesc, styles.connectingRow)}>
              <Spinner size={12} />
              <span>{t("modelAuth.fetchingModels")}</span>
            </small>
          )}
          {login.warning && <small {...stylex.props(settingsStyles.labelDesc)}>{t("modelAuth.refreshFailed", { reason: login.warning })}</small>}
        </div>
      );
    }
    if (failedLogin) {
      return (
        <p {...stylex.props(styles.text, login.state === "error" && settingsStyles.errorText)}>
          {login.state === "error" ? (login.error ?? t("modelAuth.failed")) : t("modelAuth.cancelled")}
        </p>
      );
    }
    const prompt = login.prompt;
    const pasteAddress = loopbackReturn(login.authUrl);
    const keyPage = login.method === "api_key" ? KEY_PAGES[provider.id] : undefined;
    return (
      <div {...stylex.props(styles.steps)}>
        {login.authUrl && (
          <div {...stylex.props(styles.step)}>
            <p {...stylex.props(styles.text)}>{t("modelAuth.openPageHint", { name: provider.name })}</p>
            {/* Pi's own hint repeats the paste step below; the rest of what it says is kept. */}
            {login.instructions && !(pasteAddress && login.prompt?.type === "manual_code") && (
              <small {...stylex.props(settingsStyles.labelDesc)}>{login.instructions}</small>
            )}
            <Button variant="primary" icon={<Icon icon={IconSquareArrowTopRight} size={14} />} onClick={() => openPage(login.authUrl!)}>
              {t("modelAuth.openPage")}
            </Button>
          </div>
        )}
        {login.deviceCode && (
          <div {...stylex.props(styles.step)}>
            <p {...stylex.props(styles.text)}>{t("modelAuth.deviceCode", { url: hostOf(login.deviceCode.verificationUri) })}</p>
            <div {...stylex.props(styles.answerRow)}>
              <TextField
                size="sm"
                readOnly
                copyable
                aria-label={t("modelAuth.deviceCodeLabel")}
                xstyle={styles.answerField}
                value={login.deviceCode.userCode}
                inputXstyle={[sharedStyles.mono, styles.code]}
              />
              <Button variant="secondary" icon={<Icon icon={IconSquareArrowTopRight} size={14} />} onClick={() => openPage(login.deviceCode!.verificationUri)}>
                {t("modelAuth.openPage")}
              </Button>
            </div>
          </div>
        )}
        {prompt?.type === "select" && (
          <div {...stylex.props(styles.column)}>
            <p {...stylex.props(styles.text)}>{prompt.message}</p>
            {prompt.options.map((option) => (
              <WayCard key={option.id} label={option.label} hint={option.description} disabled={busy} onClick={() => void submit(undefined, option.id)} />
            ))}
          </div>
        )}
        {prompt && prompt.type !== "select" && (
          <form id={FORM_ID} {...stylex.props(styles.form)} onSubmit={(event) => void submit(event)}>
            {fallbackPaste && (
              <label htmlFor="model-auth-answer" {...stylex.props(settingsStyles.labelDesc, styles.fallbackLabel)}>
                {t("modelAuth.pasteAddress")}
              </label>
            )}
            <TextField
              id="model-auth-answer"
              size={fallbackPaste ? "sm" : "md"}
              label={fallbackPaste ? undefined : prompt.message}
              type={prompt.type === "secret" ? "password" : "text"}
              autoComplete="off"
              spellCheck={false}
              inputXstyle={sharedStyles.mono}
              value={answer}
              placeholder={prompt.placeholder}
              onChange={(e) => {
                setAnswer(e.target.value);
                if (error) setError("");
              }}
              error={error || undefined}
              hint={
                keyPage ? (
                  <a
                    href={keyPage}
                    {...stylex.props(styles.link)}
                    onClick={(event) => {
                      event.preventDefault();
                      openPage(keyPage);
                    }}
                  >
                    {t("modelAuth.getKey", { name: provider.name })}
                  </a>
                ) : undefined
              }
              autoFocus={!fallbackPaste}
            />
          </form>
        )}
        {!prompt && !login.authUrl && !login.deviceCode && (
          <p {...stylex.props(styles.text, styles.connectingRow)}>
            <Spinner size={14} />
            <span>{t("modelAuth.connecting")}</span>
          </p>
        )}
        {login.messages.length > 0 && <small {...stylex.props(settingsStyles.labelDesc)}>{login.messages.at(-1)}</small>}
        {error && !answering && <small {...stylex.props(settingsStyles.labelDesc, settingsStyles.errorText)}>{error}</small>}
      </div>
    );
  })();

  return (
    <Dialog open onOpenChange={(open) => !open && close()} title={title} width={WIDTH} flush={!provider} closeLabel={t("common.close")} footer={footer}>
      {body}
    </Dialog>
  );
}

/** One way forward, as a card the whole of which is the button. */
function WayCard({ label, hint, disabled, onClick }: { label: string; hint?: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} {...stylex.props(styles.way)}>
      <span {...stylex.props(styles.wayText)}>
        <span {...stylex.props(styles.wayLabel)}>{label}</span>
        {hint && <span {...stylex.props(styles.wayHint)}>{hint}</span>}
      </span>
      <Icon icon={IconChevronRightMedium} size={14} className={stylex.props(styles.wayChevron).className} />
    </button>
  );
}

const styles = stylex.create({
  column: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
  },
  way: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    width: "100%",
    paddingBlock: 12,
    paddingInline: 14,
    borderWidth: 0,
    borderRadius: radii.md,
    backgroundColor: colors.card,
    boxShadow: { default: shadows.card, ":hover:not(:disabled)": shadows.controlHover },
    color: colors.ink,
    fontSize: 13,
    lineHeight: "20px",
    textAlign: "start",
    opacity: { default: 1, ":disabled": 0.5 },
  },
  wayText: { display: "grid", flex: 1, gap: 2, minWidth: 0 },
  wayLabel: { fontWeight: 500, color: colors.strong, overflowWrap: "anywhere" },
  wayHint: { color: colors.muted, overflowWrap: "anywhere" },
  wayChevron: {
    alignSelf: "center",
    color: colors.hint,
  },
  steps: {
    display: "flex",
    flexDirection: "column",
    gap: 16,
  },
  step: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: 10,
  },
  form: {
    display: "flex",
    flexDirection: "column",
    paddingBottom: 4,
  },
  fallbackLabel: {
    marginBottom: 6,
  },
  text: {
    margin: 0,
    fontSize: 13,
    lineHeight: "20px",
    color: colors.text,
  },
  connectingRow: {
    display: "inline-flex",
    alignItems: "center",
    gap: 8,
  },
  link: {
    color: colors.text,
    textDecorationLine: "underline",
    textDecorationColor: colors.line,
    textUnderlineOffset: "2px",
  },
  back: {
    marginInlineEnd: "auto",
  },
  answerRow: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    width: "100%",
  },
  answerField: {
    flex: 1,
    minWidth: 0,
  },
  code: {
    fontSize: 16,
    letterSpacing: "0.08em",
  },
  done: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    paddingBlock: 12,
    paddingInline: 14,
    borderRadius: radii.md,
    backgroundColor: colors.okSoft,
    color: colors.ok,
    fontWeight: 500,
  },
});
