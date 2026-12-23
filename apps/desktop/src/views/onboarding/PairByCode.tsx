// Connecting to another computer: the 8 digits it shows, and which computer that is. One nearby that is waiting to be
// paired is found by itself (src/pairing-beacon.ts); only without one, or on request, is there an address to type. A pairing link pasted in place of
// the digits goes on to be confirmed (Onboarding.tsx), as a link opened from elsewhere does.
import * as stylex from "@stylexjs/stylex";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { CodeInput } from "@/components/ui/CodeField";
import { TextField } from "@/components/ui/TextField";
import { IconCheckmark1 } from "@/icons/central";
import { colors, radii } from "@/theme/tokens.stylex";
import type { FoundServer } from "../../../../../src/pairing-beacon.ts";
import { addressUrl, codeDigits, SHORT_CODE_DIGITS } from "../../../../../src/shared/pairing-text.ts";
import type { GookoClient, SafePairLink, PairByCode as Target } from "../../client.ts";
import { type PlainMessageKey, useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { pairingAttempts, pairingErrorMessage, parseClientPairingLink, pathBlocked } from "../../pairing.ts";
import { styles as onboarding } from "../Onboarding.styles.ts";

/** Between two looks around the network. */
const LOOK_AGAIN_MS = 1000;

/** How long a computer nearby may take to be found before the address is asked for. */
const FOUND_WITHIN_MS = 2500;
/** Only the Mac app looks around the network (src/pairing-beacon.ts `findServers`). */
const LOOKS_AROUND = /mac/i.test(navigator.platform);

/** The computers nearby waiting to be paired, asked for while the screen shows; `looking` until one had time to be found. */
function useFoundServers(client: GookoClient): { found: readonly FoundServer[]; looking: boolean } {
  const [found, setFound] = useState<readonly FoundServer[]>([]);
  const [looking, setLooking] = useState(LOOKS_AROUND);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let gone = false;
    const patience = setTimeout(() => setLooking(false), FOUND_WITHIN_MS);
    const look = async () => {
      const next = await client.findServers().catch(() => []);
      if (gone) return;
      setFound((seen) => (seen.map((s) => s.url).join() === next.map((s) => s.url).join() ? seen : next));
      timer = setTimeout(look, LOOK_AGAIN_MS);
    };
    void look();
    return () => {
      gone = true;
      clearTimeout(timer);
      clearTimeout(patience);
    };
  }, [client]);
  return { found, looking: looking && found.length === 0 };
}

export function PairByCode({
  client,
  busy,
  clipLink,
  onPair,
  onLink,
}: {
  client: GookoClient;
  busy: boolean;
  /** A pairing link on the clipboard. */
  clipLink?: SafePairLink;
  onPair: (target: Target) => Promise<void>;
  onLink: (link: string) => void;
}) {
  const t = useT();
  const { found, looking } = useFoundServers(client);
  const [digits, setDigits] = useState("");
  const [picked, setPicked] = useState<string>();
  /** What was typed for an address; undefined while a computer nearby is chosen instead. */
  const [typed, setTyped] = useState<string>();
  const [codeError, setCodeError] = useState("");
  const [addressProblem, setAddressProblem] = useState<PlainMessageKey>();
  const codeInput = useRef<HTMLInputElement>(null);

  // One that is gone from the network is not chosen any more, and with several the person says which.
  const nearby = found.find((server) => server.url === picked) ?? (found.length === 1 ? found[0] : undefined);
  const typing = typed !== undefined || (found.length === 0 && !looking);
  const chosen = typing ? Boolean(typed?.trim()) : nearby !== undefined;

  useEffect(() => codeInput.current?.focus(), []);

  const typeCode = (text: string) => {
    const link = parseClientPairingLink(text);
    if (link) return onLink(link.link);
    // One digit more than there is room for.
    if (/^\d+$/.test(text) && text.length === SHORT_CODE_DIGITS + 1 && text.startsWith(digits)) return;
    const next = codeDigits(text);
    setCodeError(next === undefined ? t(text.trim().startsWith("gooko:") ? "pair.badLink" : "pair.badCode") : "");
    if (next !== undefined) setDigits(next);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || digits.length !== SHORT_CODE_DIGITS || !chosen) return;
    const url = typing ? addressUrl(typed ?? "") : nearby?.url;
    setCodeError("");
    setAddressProblem(url ? undefined : "pair.badAddress");
    if (!url) return;
    try {
      await onPair({ digits, url });
    } catch (reason) {
      // An address that did not answer says why; everything else is about the code.
      const [failed] = pairingAttempts(reason);
      if (failed) return setAddressProblem(failed.why);
      setCodeError(pairingErrorMessage(reason, t));
      codeInput.current?.focus();
    }
  };

  const switchTo = (address: string | undefined) => {
    setTyped(address);
    setAddressProblem(undefined);
  };

  return (
    <form {...stylex.props(styles.form)} onSubmit={(event) => void submit(event)}>
      <CodeInput ref={codeInput} label={t("onboarding.code")} code={digits} onText={typeCode} error={codeError} />

      {typing ? (
        <TextField
          size="lg"
          label={t("onboarding.address")}
          value={typed ?? ""}
          onChange={(event) => switchTo(event.target.value)}
          autoFocus={typed !== undefined}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="192.168.1.20"
          error={addressProblem && t(addressProblem)}
          hint={
            found.length > 0 ? (
              <button type="button" {...stylex.props(styles.textButton)} onClick={() => switchTo(undefined)}>
                {t("onboarding.addressNearby")}
              </button>
            ) : (
              t("onboarding.addressHint")
            )
          }
        />
      ) : (
        <div {...stylex.props(styles.where)}>
          {looking ? (
            <StatusText tone="muted" dot={false}>
              {t("onboarding.addressLooking")}
            </StatusText>
          ) : found.length === 1 ? (
            <span {...stylex.props(styles.only)}>
              <Icon icon={IconCheckmark1} size={14} className={stylex.props(styles.tick).className} />
              <span {...stylex.props(styles.name)}>{t("onboarding.addressFound", { name: found[0]!.name })}</span>
            </span>
          ) : (
            <div role="radiogroup" aria-label={t("onboarding.addressPick")} {...stylex.props(styles.several)}>
              {found.map((server) => (
                <label key={server.url} {...stylex.props(styles.server, server === nearby && styles.serverOn)}>
                  <input
                    type="radio"
                    name="nearby"
                    {...stylex.props(styles.radio)}
                    checked={server === nearby}
                    onChange={() => {
                      setPicked(server.url);
                      setAddressProblem(undefined);
                    }}
                  />
                  <span {...stylex.props(styles.name)}>{server.name}</span>
                  {server === nearby && <Icon icon={IconCheckmark1} size={14} />}
                </label>
              ))}
            </div>
          )}
          <button type="button" {...stylex.props(styles.textButton)} onClick={() => switchTo("")}>
            {t("onboarding.addressByHand")}
          </button>
          {addressProblem && (
            <p role="alert" {...stylex.props(styles.problem)}>
              {t(addressProblem)}
            </p>
          )}
        </div>
      )}
      {addressProblem && pathBlocked([{ why: addressProblem }]) && <p {...stylex.props(onboarding.networkTip)}>{t("onboarding.remoteTailscaleTip")}</p>}

      <div data-shot="ob-actions" {...stylex.props(onboarding.actions)}>
        <Button type="submit" xstyle={onboarding.cta} loading={busy} disabled={digits.length !== SHORT_CODE_DIGITS || !chosen}>
          {busy ? t("pair.busy") : t("onboarding.pair")}
        </Button>
        {clipLink && (
          <Button variant="ghost" xstyle={onboarding.cta} disabled={busy} onClick={() => onLink(clipLink.link)}>
            {t("onboarding.useClipboardLink")}
          </Button>
        )}
      </div>
    </form>
  );
}

const styles = stylex.create({
  form: { display: "flex", flexDirection: "column", gap: 16 },
  textButton: {
    flex: "none",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    font: "inherit",
    color: { default: colors.muted, ":hover": colors.ink },
  },
  where: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: 12,
    rowGap: 8,
    fontSize: 13,
    lineHeight: "20px",
    color: colors.muted,
  },
  only: { display: "flex", alignItems: "center", gap: 6, minWidth: 0, color: colors.ink },
  tick: { flex: "none", color: colors.muted },
  name: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  several: { display: "flex", flexDirection: "column", gap: 2, width: "100%", padding: 4, borderRadius: radii.lg, backgroundColor: colors.tray },
  server: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: 8,
    height: 32,
    paddingInline: 10,
    borderRadius: radii.md,
    color: { default: colors.text, ":hover": colors.ink },
    outline: { default: null, ":has(:focus-visible)": `2px solid ${colors.focus}` },
  },
  serverOn: { backgroundColor: colors.card, color: colors.strong },
  radio: { position: "absolute", inset: 0, margin: 0, opacity: 0 },
  problem: { width: "100%", margin: 0, color: colors.ink },
});
