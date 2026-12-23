// The dialog that shows a fresh one-time pairing from the server for 10 minutes: digits to type and a QR code to scan.
// What only some need is folded under them: the address, for a device that does not find this computer by itself, and the
// link.

import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { CodeTiles } from "@/components/ui/CodeField";
import { Dialog } from "@/components/ui/Dialog";
import { Tick } from "@/components/ui/floating";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { useCopyFeedback } from "@/components/ui/useCopyFeedback";
import { IconChevronRightMedium } from "@/icons/central";
import { colors, layout, motion, radii } from "@/theme/tokens.stylex";
import { shortAddress } from "../../../../src/shared/pairing-text.ts";
import { type GookoClient, useClient } from "../client.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { pairingErrorMessage, shortFingerprint } from "../pairing.ts";
import { findNewlyPairedDeviceId } from "../views/settings/pairDeviceDiff.ts";
import { QrCode } from "./QrCode.tsx";

interface PairingOffer {
  readonly link: string;
  readonly shortCode: string;
  readonly urls: readonly string[];
  readonly fingerprint: string;
  readonly expiresAt: number;
}

const QR_SIZE = 168;

function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const min = Math.floor(total / 60);
  const sec = total % 60;
  return `${min}:${String(sec).padStart(2, "0")}`;
}

export function PairDeviceDialog({
  open,
  onOpenChange,
  client,
  member,
  knownDeviceIds,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  client: GookoClient;
  /** A member's invite instead of a device of the owner's own: the link pairs a device of theirs. */
  member?: { readonly id: string; readonly name: string };
  /** Device ids already paired before this dialog opened, so reconnecting devices never false-trigger "paired". */
  knownDeviceIds?: readonly string[];
}) {
  const t = useT();
  const onlineDevices = useClient(client, () => client.onlineDevices);
  const [offer, setOffer] = useState<PairingOffer>();
  const [deadline, setDeadline] = useState(0);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<unknown>();
  const error = failure === undefined ? "" : pairingErrorMessage(failure, t);
  const { copied, copy } = useCopyFeedback();
  const [now, setNow] = useState(Date.now());
  const [baselineIds, setBaselineIds] = useState<readonly string[] | undefined>();
  const [pairedDeviceId, setPairedDeviceId] = useState<string | undefined>();
  // Only a Mac tells the devices around it where it is (src/pairing-beacon.ts): for any other host the address is needed.
  const announced = useClient(client, () => client.hostInfo?.platform === "darwin");
  const [otherToggled, setOtherToggled] = useState<boolean>();
  const otherOpen = otherToggled ?? !announced;
  const otherId = useId();
  const reqId = useRef(0);
  const knownDeviceIdsRef = useRef(knownDeviceIds);
  knownDeviceIdsRef.current = knownDeviceIds;
  const memberId = member?.id;
  // A new code ends the one shown (src/accounts.ts `createInvite`), so this may change only with whom it is for: not with
  // the language, nor with a `member` object made anew by each render of the settings around it.
  const generate = useCallback(async () => {
    const id = ++reqId.current;
    setLoading(true);
    setFailure(undefined);
    try {
      const next = memberId
        ? ((await client.request<{ invite: PairingOffer }>("members", { op: "invite", id: memberId })).invite as PairingOffer)
        : await client.request<PairingOffer>("create_pairing");
      if (reqId.current !== id) return;
      const receivedAt = Date.now();
      setOffer(next);
      // Anchor against minor clock skew between the host and this Mac so countdown never starts above 10:00.
      setDeadline(Math.min(next.expiresAt, receivedAt + 10 * 60_000));
      setNow(receivedAt);
    } catch (reason) {
      if (reqId.current !== id) return;
      setOffer(undefined);
      setDeadline(0);
      setFailure(reason ?? "");
    } finally {
      if (reqId.current === id) setLoading(false);
    }
  }, [client, memberId]);

  // A new link after a device paired: that device is known now, and the next one is told apart from it.
  const regenerate = () => {
    if (pairedDeviceId) {
      setBaselineIds((known) => (known ? [...known, pairedDeviceId] : known));
      setPairedDeviceId(undefined);
    }
    void generate();
  };

  useEffect(() => {
    if (open) {
      setBaselineIds(knownDeviceIdsRef.current ? [...knownDeviceIdsRef.current] : undefined);
      setPairedDeviceId(undefined);
      setOtherToggled(undefined);
      void generate();
    } else {
      reqId.current += 1;
      setOffer(undefined);
      setDeadline(0);
      setFailure(undefined);
      setLoading(false);
      setBaselineIds(undefined);
      setPairedDeviceId(undefined);
    }
  }, [open, generate]);

  useEffect(() => {
    if (!open || pairedDeviceId) return;
    const found = findNewlyPairedDeviceId(baselineIds, onlineDevices, Boolean(member));
    if (found) setPairedDeviceId(found);
  }, [open, pairedDeviceId, baselineIds, onlineDevices, member]);

  const remaining = offer ? Math.max(0, deadline - now) : 0;
  const expired = Boolean(offer) && remaining <= 0;

  useEffect(() => {
    if (!open || !offer || expired) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [open, offer, expired]);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={member ? t("members.inviteTitle", { name: member.name }) : t("devices.pairDialogTitle")}
      description={member ? t("members.inviteDesc", { name: member.name }) : t("devices.pairDialogDesc")}
      size="sm"
      closeLabel={t("common.close")}
    >
      {loading && !offer ? (
        <Loading label={t("chat.loading")} xstyle={styles.body}>
          <Skeleton width="100%" height={44} radius={8} />
          <Skeleton width={160} height={12} line />
          <Skeleton width={QR_SIZE} height={QR_SIZE} radius={12} />
        </Loading>
      ) : error ? (
        <div {...stylex.props(styles.failed)}>
          <p {...stylex.props(styles.failedText)} role="alert">
            {error}
          </p>
          <Button variant="secondary" loading={loading} onClick={regenerate}>
            {t("settings.retry")}
          </Button>
        </div>
      ) : offer ? (
        <div {...stylex.props(styles.body)}>
          <div {...stylex.props(styles.codeBlock)}>
            <CodeTiles code={offer.shortCode} faded={expired} />
            <div {...stylex.props(styles.under)}>
              {pairedDeviceId ? (
                <span {...stylex.props(styles.paired)} role="status">
                  <span {...stylex.props(styles.pairedTick)} aria-hidden="true">
                    <Tick />
                  </span>
                  <StatusText tone="ok" dot={false}>
                    {t("devices.pairDone")}
                  </StatusText>
                </span>
              ) : (
                <StatusText tone={expired ? "warn" : "muted"} dot={expired}>
                  {expired ? t("devices.pairExpired") : t("devices.pairExpiresIn", { time: formatCountdown(remaining) })}
                </StatusText>
              )}
              <button type="button" {...stylex.props(styles.textButton)} disabled={loading} onClick={regenerate}>
                {t("devices.pairRegenerate")}
              </button>
            </div>
          </div>

          <QrCode value={offer.link} size={QR_SIZE} label={t("devices.pairQrLabel")} expired={expired} />

          <div {...stylex.props(styles.other)}>
            <button
              type="button"
              aria-expanded={otherOpen}
              aria-controls={otherId}
              {...stylex.props(styles.otherToggle)}
              onClick={() => setOtherToggled(!otherOpen)}
            >
              {t("devices.pairOther")}
              <Icon icon={IconChevronRightMedium} size={12} className={stylex.props(styles.chevron, otherOpen && styles.chevronOpen).className} />
            </button>
            {otherOpen && (
              <dl id={otherId} {...stylex.props(styles.facts)}>
                <dt>{t("devices.pairAddresses")}</dt>
                <dd {...stylex.props(styles.fact)}>
                  {offer.urls.map((url) => (
                    <span key={url}>{shortAddress(url)}</span>
                  ))}
                </dd>
                <dt>{t("devices.pairLink")}</dt>
                <dd {...stylex.props(styles.fact)}>
                  <button type="button" {...stylex.props(styles.textButton)} disabled={expired} onClick={() => void copy(offer.link)}>
                    {copied ? t("session.copied") : t("common.copyLink")}
                  </button>
                </dd>
                <dt>{t("devices.pairSecurityCode")}</dt>
                <dd {...stylex.props(styles.fact)} title={offer.fingerprint}>
                  {shortFingerprint(offer.fingerprint)}
                </dd>
              </dl>
            )}
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}

const styles = stylex.create({
  body: { display: "flex", flexDirection: "column", alignItems: "center", gap: 20, paddingTop: 4 },
  failed: { display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 12 },
  failedText: { margin: 0, color: colors.ink },
  codeBlock: { display: "flex", flexDirection: "column", gap: 10, width: "100%" },
  under: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 },
  textButton: {
    // Easier to hit than the word is tall, without moving it.
    position: "relative",
    "::after": { content: '""', position: "absolute", insetBlock: -6, insetInline: -6 },
    padding: 0,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: "transparent",
    font: "inherit",
    fontWeight: 500,
    color: colors.strong,
    textDecorationLine: { default: "none", ":hover:not(:disabled)": "underline" },
    textUnderlineOffset: "3px",
    opacity: { default: null, ":disabled": 0.5 },
  },
  paired: { display: "inline-flex", alignItems: "center", gap: 6 },
  pairedTick: { display: "grid", placeItems: "center", color: colors.ok },
  other: { width: "100%", paddingTop: 14, borderTopWidth: "0.5px", borderTopStyle: "solid", borderTopColor: colors.line },
  otherToggle: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    width: "100%",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    font: "inherit",
    color: { default: colors.muted, ":hover": colors.ink },
  },
  chevron: { color: colors.hint, transitionProperty: "transform", transitionDuration: motion.fast, transitionTimingFunction: layout.ease },
  chevronOpen: { transform: "rotate(90deg)" },
  facts: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    columnGap: 16,
    rowGap: 8,
    marginBlock: 0,
    marginInline: 0,
    paddingTop: 12,
    color: colors.muted,
  },
  fact: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-end",
    margin: 0,
    fontVariantNumeric: "tabular-nums",
    color: colors.ink,
    userSelect: "text",
    overflowWrap: "anywhere",
  },
});
