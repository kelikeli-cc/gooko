// Connecting to another computer: the 8 digits it shows, and which computer that is. One nearby that is waiting to be
// paired fills in its address by itself (src/pairing-beacon.ts); any other is typed. A pairing link pasted in place of
// the digits goes on to be confirmed (Onboarding.tsx), as a link opened from elsewhere does.
import * as stylex from "@stylexjs/stylex";
import { type FormEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/TextField";
import { sharedStyles } from "@/theme/shared.styles";
import { colors } from "@/theme/tokens.stylex";
import type { FoundServer } from "../../../../../src/pairing-beacon.ts";
import { addressUrl, codeDigits, SHORT_CODE_DIGITS, shortAddress, spacedCode } from "../../../../../src/shared/pairing-text.ts";
import type { GookoClient, SafePairLink, PairByCode as Target } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { pairingAttempts, pairingErrorMessage, parseClientPairingLink, pathBlocked } from "../../pairing.ts";
import { styles as onboarding } from "../Onboarding.styles.ts";

/** Between two looks around the network. */
const LOOK_AGAIN_MS = 1500;

/** The computers nearby waiting to be paired, looked for while the screen shows. One seen stays: a single look can miss it. */
function useFoundServers(client: GookoClient): readonly FoundServer[] {
  const [found, setFound] = useState<readonly FoundServer[]>([]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let gone = false;
    const look = async () => {
      const next = await client.findServers().catch(() => []);
      if (gone) return;
      setFound((seen) => [...seen, ...next.filter((server) => !seen.some(({ url }) => url === server.url))]);
      timer = setTimeout(look, LOOK_AGAIN_MS);
    };
    void look();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [client]);
  return found;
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
  const found = useFoundServers(client);
  const [digits, setDigits] = useState("");
  const [typedAddress, setTypedAddress] = useState<string>();
  const [codeError, setCodeError] = useState("");
  const [addressError, setAddressError] = useState("");
  const [blocked, setBlocked] = useState(false);
  const codeInput = useRef<HTMLInputElement>(null);
  /** Where the caret goes once the digits are spaced again: after as many of them as it was. */
  const caret = useRef<number>(undefined);

  const address = typedAddress ?? (found.length === 1 ? shortAddress(found[0]!.url) : "");
  const nearby = found.find((server) => server.url === addressUrl(address));

  useEffect(() => codeInput.current?.focus(), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: whenever the digits change
  useLayoutEffect(() => {
    if (caret.current !== undefined) codeInput.current?.setSelectionRange(caret.current, caret.current);
    caret.current = undefined;
  }, [digits]);

  const typeCode = (text: string, at: number) => {
    const link = parseClientPairingLink(text);
    if (link) return onLink(link.link);
    const next = codeDigits(text);
    setCodeError(next === undefined ? t(text.trim().startsWith("gooko:") ? "pair.badLink" : "pair.badCode") : "");
    if (next === undefined) return;
    caret.current = spacedCode(codeDigits(text.slice(0, at)) ?? "").length;
    setDigits(next);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || digits.length !== SHORT_CODE_DIGITS || !address.trim()) return;
    setCodeError("");
    setBlocked(false);
    setAddressError(addressUrl(address) ? "" : t("pair.badAddress"));
    if (!addressUrl(address)) return;
    try {
      await onPair({ digits, address });
    } catch (reason) {
      // An address that did not answer says why; everything else is about the code.
      const [failed] = pairingAttempts(reason);
      if (failed) {
        setAddressError(t(failed.why));
        setBlocked(pathBlocked([failed]));
      } else setCodeError(pairingErrorMessage(reason, t));
    }
  };

  return (
    <form {...stylex.props(styles.form)} onSubmit={(event) => void submit(event)}>
      <TextField
        ref={codeInput}
        size="lg"
        label={t("onboarding.code")}
        value={spacedCode(digits)}
        onChange={(event) => typeCode(event.target.value, event.target.selectionStart ?? event.target.value.length)}
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        placeholder="0000 0000"
        inputXstyle={[sharedStyles.mono, styles.code]}
        hint={
          codeError ? (
            <Refused>{codeError}</Refused>
          ) : clipLink ? (
            <button type="button" {...stylex.props(onboarding.noteLink, styles.textButton)} onClick={() => onLink(clipLink.link)}>
              {t("onboarding.useClipboardLink")}
            </button>
          ) : undefined
        }
      />
      <div {...stylex.props(styles.where)}>
        <TextField
          size="lg"
          label={t("onboarding.address")}
          value={address}
          onChange={(event) => {
            setTypedAddress(event.target.value);
            setAddressError("");
            setBlocked(false);
          }}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="192.168.1.20"
          hint={addressError ? <Refused>{addressError}</Refused> : nearby ? t("onboarding.addressFound", { name: nearby.name }) : t("onboarding.addressHint")}
        />
        {found.length > 1 && (
          <div {...stylex.props(styles.nearby)}>
            {found.map((server) => (
              <Button
                key={server.url}
                size="sm"
                variant="secondary"
                aria-pressed={server === nearby}
                onClick={() => {
                  setTypedAddress(shortAddress(server.url));
                  setAddressError("");
                }}
              >
                {server.name}
              </Button>
            ))}
          </div>
        )}
      </div>
      {blocked && <p {...stylex.props(onboarding.networkTip)}>{t("onboarding.remoteTailscaleTip")}</p>}
      <div data-shot="ob-actions" {...stylex.props(onboarding.actions)}>
        <Button type="submit" xstyle={onboarding.cta} loading={busy} disabled={digits.length !== SHORT_CODE_DIGITS || !address.trim()}>
          {busy ? t("pair.busy") : t("onboarding.pair")}
        </Button>
      </div>
    </form>
  );
}

/** Why it did not work, in ink: a typo or a computer that is off is no danger, so nothing turns red. */
const Refused = ({ children }: { children: string }) => (
  <span role="alert" {...stylex.props(styles.refused)}>
    {children}
  </span>
);

const styles = stylex.create({
  refused: { color: colors.ink },
  form: { display: "flex", flexDirection: "column", gap: 16 },
  code: { fontSize: 16, letterSpacing: "0.08em", fontVariantNumeric: "tabular-nums" },
  textButton: { padding: 0, borderWidth: 0, backgroundColor: "transparent", font: "inherit" },
  where: { display: "flex", flexDirection: "column", gap: 8 },
  nearby: { display: "flex", flexWrap: "wrap", gap: 6 },
});
