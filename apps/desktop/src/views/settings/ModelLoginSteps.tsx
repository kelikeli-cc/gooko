// What a sign-in to a model provider shows while it runs (useModelLogin): who it is with and how far along, then the
// one thing to do. ModelLoginDialog puts it in a dialog, first-run setup on its page.

import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import type { XStyle } from "@/components/ui/sx";
import { TextField } from "@/components/ui/TextField";
import { IconCheckCircle2, IconChevronRightMedium, IconExclamationTriangle } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { colors, layout, motion, radii, shadows } from "@/theme/tokens.stylex";
import { ProviderMark } from "../../components/ProviderMark.tsx";
import { type PlainMessageKey, useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { accountName, type LoginStep, loginIntro } from "./loginFlow.ts";
import { doneOnHost, errorWords, noticeWords, questionWords, wayWords } from "./loginWords.ts";
import { type ModelLoginFlow, openPage } from "./useModelLogin.ts";

const FORM_ID = "model-auth-answer-form";
/** Where a provider hands out API keys, for the ones people use most. */
const KEY_PAGES: Record<string, { readonly url: string; readonly name?: string }> = {
  anthropic: { url: "https://console.anthropic.com/settings/keys" },
  openai: { url: "https://platform.openai.com/api-keys" },
  google: { url: "https://aistudio.google.com/apikey", name: "Google AI Studio" },
  openrouter: { url: "https://openrouter.ai/settings/keys" },
  deepseek: { url: "https://platform.deepseek.com/api_keys" },
  mistral: { url: "https://console.mistral.ai/api-keys" },
  groq: { url: "https://console.groq.com/keys" },
  xai: { url: "https://console.x.ai" },
};
/** The site of a device-code page, for the text: the button opens the whole address (its query holds the code). */
const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

const STATUS: Partial<Record<LoginStep, PlainMessageKey>> = {
  connecting: "modelAuth.connecting",
  browser: "modelAuth.waitingBrowser",
  code: "modelAuth.waitingBrowser",
  device: "modelAuth.waitingBrowser",
  finishing: "modelAuth.finishing",
};

const INTROS: Record<NonNullable<ReturnType<typeof loginIntro>>, PlainMessageKey> = {
  browser: "modelAuth.introBrowser",
  address: "modelAuth.introAddress",
  code: "modelAuth.introCode",
  device: "modelAuth.introDevice",
};

/** The title and the sentence under it. */
export function useLoginHead(flow: ModelLoginFlow): { title: string; intro?: string } {
  const t = useT();
  const { provider, method, step } = flow;
  if (!provider) return { title: t("modelAuth.title") };
  const name = accountName(provider, method);
  if (method === "api_key")
    return { title: t("modelAuth.titleKey", { name }), intro: flow.onHost ? t("modelAuth.introKey") : t("modelAuth.introKeyRemote", { host: flow.host }) };
  const intro = step === "failed" || step === "choose" || step === "answer" ? undefined : loginIntro(flow.login, flow.onHost);
  return { title: t("modelAuth.titleProvider", { name }), intro: intro && t(INTROS[intro]) };
}

/** `action`: the step's button (useLoginAction) where there is no footer for it; the way out then stays under it. */
export function ModelLoginSteps({ flow, action }: { flow: ModelLoginFlow; action?: ReactNode }) {
  const t = useT();
  const { provider, method, login, step, answer, busy, error } = flow;
  if (!provider) return null;
  const { prompt, deviceCode, authUrl } = login ?? {};
  const keyPage = method === "api_key" ? KEY_PAGES[provider.id] : undefined;
  const status = step === "done" ? (login?.refreshing ? "modelAuth.fetchingModels" : "modelAuth.signedIn") : STATUS[step];
  /** In the reader's words where they are known, else as Pi wrote it. */
  const inWords = (words: (text: string) => PlainMessageKey | undefined, text: string) => {
    const key = words(text);
    return key ? t(key) : text;
  };
  const notice = login?.notice;
  const reason = login?.error || error;
  const field = (
    <form id={FORM_ID} onSubmit={flow.submit}>
      <TextField
        size="lg"
        label={step === "answer" && prompt ? inWords(questionWords, prompt.message) : undefined}
        aria-label={step === "browser" ? t("modelAuth.pasteAddress") : step === "code" ? t("modelAuth.codeLabel") : undefined}
        type={prompt?.type === "secret" ? "password" : "text"}
        autoComplete="off"
        spellCheck={false}
        inputXstyle={sharedStyles.mono}
        value={answer}
        placeholder={step === "code" ? t("modelAuth.codeLabel") : prompt && "placeholder" in prompt ? prompt.placeholder : undefined}
        onChange={(e) => flow.setAnswer(e.target.value)}
        error={error || undefined}
        hint={
          step === "code" && authUrl ? (
            <button type="button" {...stylex.props(styles.link)} onClick={() => openPage(authUrl)}>
              {t("modelAuth.openPageAgain")}
            </button>
          ) : keyPage ? (
            <button type="button" {...stylex.props(styles.link)} onClick={() => openPage(keyPage.url)}>
              {t("modelAuth.getKey", { name: keyPage.name ?? provider.name })}
            </button>
          ) : undefined
        }
        autoFocus={step === "answer" || step === "code"}
      />
    </form>
  );

  return (
    <div {...stylex.props(styles.steps)}>
      {status && (
        <div {...stylex.props(styles.account)} role="status">
          <span {...stylex.props(styles.tile)} aria-hidden="true">
            <ProviderMark provider={provider.id} size={18} />
          </span>
          <span {...stylex.props(styles.accountText)}>
            <span {...stylex.props(styles.accountName)}>{accountName(provider, method)}</span>
            <span {...stylex.props(styles.accountStatus)}>{t(status)}</span>
          </span>
          {step === "done" && !login?.refreshing ? (
            <Icon icon={IconCheckCircle2} size={20} className={stylex.props(styles.ok).className} />
          ) : (
            <Spinner size={14} />
          )}
        </div>
      )}
      {step === "failed" && (
        <div {...stylex.props(styles.alert)} role="alert">
          <Icon icon={IconExclamationTriangle} className={stylex.props(styles.alertIcon).className} />
          <span {...stylex.props(styles.alertText)}>
            {t(login?.state === "cancelled" ? "modelAuth.cancelled" : "modelAuth.failed")}
            {reason && <small {...stylex.props(styles.detail)}>{inWords(errorWords, reason)}</small>}
          </span>
        </div>
      )}
      {step === "done" && login?.warning && <small {...stylex.props(styles.note)}>{t("modelAuth.refreshFailed", { reason: login.warning })}</small>}
      {step === "done" && login?.turnedOn !== undefined && <small {...stylex.props(styles.note)}>{t("modelAuth.turnedOn", { count: login.turnedOn })}</small>}
      {step === "device" && deviceCode && (
        <TextField
          size="lg"
          readOnly
          copyable
          label={t("modelAuth.deviceCode", { url: hostOf(deviceCode.verificationUri) })}
          value={deviceCode.userCode}
          inputXstyle={[sharedStyles.mono, styles.code]}
        />
      )}
      {step === "choose" && prompt?.type === "select" && (
        <div {...stylex.props(styles.ways)}>
          <p {...stylex.props(styles.note)}>{inWords(questionWords, prompt.message)}</p>
          {prompt.options.map((option) => (
            <WayCard
              key={option.id}
              label={inWords(() => wayWords(option.id), option.label)}
              hint={option.description}
              disabled={busy}
              onClick={() => flow.submit(undefined, option.id)}
            />
          ))}
          {error && <small {...stylex.props(styles.note, styles.bad)}>{error}</small>}
        </div>
      )}
      {(step === "answer" || step === "code") && field}
      {notice && <small {...stylex.props(styles.note)}>{inWords(noticeWords, notice)}</small>}
      {!flow.onHost && (doneOnHost(notice) || (step === "answer" && doneOnHost(prompt?.message))) && (
        <small {...stylex.props(styles.note)}>{t("modelAuth.onHost", { host: flow.host })}</small>
      )}
      {action}
      {step === "browser" && authUrl && (
        // The browser normally finishes by itself; pasting its address is the way out when it can't.
        <Fallback startOpen={!flow.onHost} hangs={action !== undefined}>
          {field}
          <Button type="submit" form={FORM_ID} variant="secondary" loading={busy} disabled={!flow.canSubmit} xstyle={styles.fallbackSend}>
            {t("modelAuth.continue")}
          </Button>
        </Fallback>
      )}
    </div>
  );
}

/** The step's button, if it has one: in a dialog's footer or in the page. Undefined when there is only waiting to do. */
export function useLoginAction(flow: ModelLoginFlow, xstyle?: XStyle): ReactNode {
  const t = useT();
  const { step, login, busy } = flow;
  if (step === "failed")
    return (
      <Button xstyle={xstyle} loading={busy} onClick={flow.retry}>
        {t("modelAuth.retry")}
      </Button>
    );
  if (step === "answer" || step === "code")
    return (
      <Button type="submit" form={FORM_ID} xstyle={xstyle} loading={busy} disabled={!flow.canSubmit}>
        {t("modelAuth.continue")}
      </Button>
    );
  if (step === "device" && login?.deviceCode) {
    const { userCode, verificationUri } = login.deviceCode;
    return (
      <Button
        xstyle={xstyle}
        onClick={() => {
          void navigator.clipboard.writeText(userCode).catch(() => undefined);
          openPage(verificationUri);
        }}
      >
        {t("modelAuth.copyAndOpen")}
      </Button>
    );
  }
  if (step === "browser" && login?.authUrl)
    return (
      <Button variant="secondary" xstyle={xstyle} onClick={() => openPage(login.authUrl!)}>
        {t("modelAuth.openPageAgain")}
      </Button>
    );
  return undefined;
}

/** `hangs`: on a page that centers what it holds, the opened part takes no room, so nothing over it moves. */
function Fallback({ startOpen, hangs, children }: { startOpen: boolean; hangs: boolean; children: ReactNode }) {
  const t = useT();
  const [open, setOpen] = useState(startOpen);
  useEffect(() => setOpen(startOpen), [startOpen]);
  return (
    <div>
      <button type="button" aria-expanded={open} aria-controls="model-auth-fallback" {...stylex.props(styles.toggle)} onClick={() => setOpen((was) => !was)}>
        {t("modelAuth.pageBroken")}
        <Icon icon={IconChevronRightMedium} size={12} className={stylex.props(styles.chevron, open && styles.chevronOpen).className} />
      </button>
      <div {...stylex.props(hangs && styles.hangs)}>
        <div id="model-auth-fallback" inert={!open} {...stylex.props(styles.fold, open && styles.foldOpen)}>
          <div {...stylex.props(styles.foldInner)}>
            <p {...stylex.props(styles.note, styles.fallbackNote)}>{t("modelAuth.pasteAddress")}</p>
            <div {...stylex.props(styles.fallbackRow)}>{children}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** One way forward, as a card the whole of which is the button. */
function WayCard({ label, hint, disabled, onClick }: { label: string; hint?: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} {...stylex.props(styles.way)}>
      <span {...stylex.props(styles.accountText)}>
        <span {...stylex.props(styles.accountName)}>{label}</span>
        {hint && <span {...stylex.props(styles.accountStatus)}>{hint}</span>}
      </span>
      <Icon icon={IconChevronRightMedium} size={12} className={stylex.props(styles.chevron).className} />
    </button>
  );
}

const styles = stylex.create({
  steps: { display: "flex", flexDirection: "column", gap: 16 },
  // The account being connected: the same row from here through the check of its model.
  account: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    minWidth: 0,
    paddingBlock: 12,
    paddingInlineStart: 12,
    paddingInlineEnd: 16,
    borderRadius: radii.lg,
    backgroundColor: colors.tray,
  },
  tile: {
    display: "grid",
    flexShrink: 0,
    placeItems: "center",
    width: 32,
    height: 32,
    borderRadius: radii.sm,
    backgroundColor: colors.card,
    boxShadow: shadows.card,
    color: colors.ink,
  },
  accountText: { display: "flex", flexDirection: "column", gap: 1, flex: 1, minWidth: 0 },
  accountName: { fontSize: 13, lineHeight: "18px", fontWeight: 500, color: colors.strong, overflowWrap: "anywhere" },
  accountStatus: { fontSize: 12, lineHeight: "16px", color: colors.muted, overflowWrap: "anywhere" },
  ok: { flexShrink: 0, color: colors.ok },
  alert: {
    display: "flex",
    alignItems: "flex-start",
    gap: 8,
    paddingBlock: 10,
    paddingInline: 12,
    borderRadius: radii.md,
    backgroundColor: colors.chip,
    fontSize: 13,
    lineHeight: "20px",
    color: colors.ink,
  },
  alertIcon: { flexShrink: 0, marginTop: 2, color: colors.warn },
  alertText: { display: "flex", flexDirection: "column", gap: 2, minWidth: 0, overflowWrap: "anywhere" },
  detail: { fontSize: 12, lineHeight: "18px", opacity: 0.85 },
  note: { margin: 0, fontSize: 12, lineHeight: "18px", color: colors.muted, overflowWrap: "anywhere" },
  bad: { color: colors.ink },
  ways: { display: "flex", flexDirection: "column", gap: 8 },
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
    textAlign: "start",
    opacity: { default: 1, ":disabled": 0.5 },
  },
  code: { fontSize: 16, letterSpacing: "0.08em" },
  link: {
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    fontSize: "inherit",
    lineHeight: "inherit",
    color: { default: colors.text, ":hover": colors.strong },
    textDecorationLine: "underline",
    textDecorationColor: colors.line,
    textUnderlineOffset: "2px",
  },
  toggle: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    fontSize: 13,
    lineHeight: "20px",
    color: { default: colors.muted, ":hover": colors.ink },
    transitionProperty: "color",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  chevron: {
    flexShrink: 0,
    color: colors.hint,
    transitionProperty: "transform",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  chevronOpen: { transform: "rotate(90deg)" },
  fold: {
    display: "grid",
    gridTemplateRows: "0fr",
    opacity: 0,
    // Hung from a page that drags the window (`hangs`): what it holds is pressed, not dragged.
    WebkitAppRegion: "no-drag",
    transitionProperty: "grid-template-rows, opacity",
    transitionDuration: { default: motion.base, "@media (prefers-reduced-motion: reduce)": "0s" },
    transitionTimingFunction: layout.ease,
  },
  hangs: { height: 0 },
  foldOpen: { gridTemplateRows: "1fr", opacity: 1 },
  // Room for the field's focus ring, which the fold would cut.
  foldInner: { minHeight: 0, overflow: "hidden", marginInline: -4, paddingInline: 4, paddingBottom: 4 },
  fallbackNote: { paddingTop: 6, paddingBottom: 10 },
  fallbackRow: { display: "grid", gridTemplateColumns: "1fr auto", alignItems: "start", gap: 8 },
  fallbackSend: { height: 36, paddingInline: 14, borderRadius: 8 },
});
