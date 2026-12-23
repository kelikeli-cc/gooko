// The dialog that shows a fresh one-time pairing from the server for 10 minutes: digits to type, a QR code to scan, and
// the link behind both for a computer the digits do not reach.

import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Tick } from "@/components/ui/floating";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { IconArrowRotateClockwise, IconCheckmark1, IconSquareBehindSquare1 } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { colors } from "@/theme/tokens.stylex";
import { shortAddress, spacedCode } from "../../../../src/shared/pairing-text.ts";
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
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [baselineIds, setBaselineIds] = useState<readonly string[] | undefined>();
  const [pairedDeviceId, setPairedDeviceId] = useState<string | undefined>();
  const reqId = useRef(0);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mountedRef = useRef(true);
  const knownDeviceIdsRef = useRef(knownDeviceIds);
  knownDeviceIdsRef.current = knownDeviceIds;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimeout(copyTimer.current);
    };
  }, []);

  const generate = useCallback(async () => {
    const id = ++reqId.current;
    setLoading(true);
    setError("");
    setCopied(false);
    try {
      const next = member
        ? ((await client.request<{ invite: PairingOffer }>("members", { op: "invite", id: member.id })).invite as PairingOffer)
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
      setError(pairingErrorMessage(reason, t));
    } finally {
      if (reqId.current === id) setLoading(false);
    }
  }, [client, t, member]);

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
      void generate();
    } else {
      reqId.current += 1;
      clearTimeout(copyTimer.current);
      setOffer(undefined);
      setDeadline(0);
      setError("");
      setCopied(false);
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

  const copyLink = async () => {
    if (!offer) return;
    try {
      await navigator.clipboard.writeText(offer.link);
    } catch {
      return;
    }
    if (!mountedRef.current) return;
    setCopied(true);
    clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => {
      if (mountedRef.current) setCopied(false);
    }, 1800);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={member ? t("members.inviteTitle", { name: member.name }) : t("devices.pairDialogTitle")}
      description={member ? t("members.inviteDesc", { name: member.name }) : t("devices.pairDialogDesc")}
      size="sm"
      closeLabel={t("common.close")}
      footer={
        <>
          <Button
            variant="ghost"
            icon={<Icon icon={copied ? IconCheckmark1 : IconSquareBehindSquare1} size={14} />}
            disabled={!offer || expired}
            onClick={() => void copyLink()}
          >
            {copied ? t("session.copied") : t("common.copyLink")}
          </Button>
          <Button variant="secondary" icon={<Icon icon={IconArrowRotateClockwise} size={14} />} loading={loading} onClick={regenerate}>
            {t("devices.pairRegenerate")}
          </Button>
          <Button onClick={() => onOpenChange(false)}>{t("common.close")}</Button>
        </>
      }
    >
      {loading && !offer ? (
        <Loading label={t("chat.loading")} xstyle={styles.body}>
          <Skeleton width={180} height={28} line />
          <Skeleton width={188} height={188} radius={12} />
          <Skeleton width={220} height={12} line />
        </Loading>
      ) : error ? (
        <div {...stylex.props(styles.errorBox)}>
          <p {...stylex.props(sharedStyles.note)} role="alert">
            {error}
          </p>
        </div>
      ) : offer ? (
        <div {...stylex.props(styles.body)}>
          <div {...stylex.props(styles.codeBlock)}>
            <span {...stylex.props(sharedStyles.mono, styles.code, expired && styles.codeExpired)}>{spacedCode(offer.shortCode)}</span>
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
              <StatusText tone={expired || remaining < 90_000 ? "warn" : "muted"} dot={expired}>
                {expired ? t("devices.pairExpired") : t("devices.pairExpiresIn", { time: formatCountdown(remaining) })}
              </StatusText>
            )}
          </div>

          <div {...stylex.props(styles.qrBox)}>
            <QrCode value={offer.link} size={184} label={t("devices.pairQrLabel")} expired={expired} />
            {expired && (
              <div {...stylex.props(styles.qrOverlay)}>
                <Button size="sm" icon={<Icon icon={IconArrowRotateClockwise} size={14} />} onClick={regenerate}>
                  {t("devices.pairRegenerate")}
                </Button>
              </div>
            )}
          </div>

          <dl {...stylex.props(styles.facts)}>
            {offer.urls.length > 0 && (
              <>
                <dt>{t("devices.pairAddresses")}</dt>
                <dd {...stylex.props(sharedStyles.mono, styles.fact)}>
                  {offer.urls.map((url) => (
                    <span key={url}>{shortAddress(url)}</span>
                  ))}
                </dd>
              </>
            )}
            <dt>{t("devices.pairSecurityCode")}</dt>
            <dd {...stylex.props(sharedStyles.mono, styles.fact)} title={offer.fingerprint}>
              {shortFingerprint(offer.fingerprint)}
            </dd>
          </dl>
          <p {...stylex.props(styles.note)}>{t("devices.pairSecurityNote")}</p>
        </div>
      ) : null}
    </Dialog>
  );
}

const styles = stylex.create({
  body: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 14,
    paddingBlock: 4,
    paddingInline: 0,
  },
  errorBox: {
    paddingBlock: 8,
    paddingInline: 0,
  },
  qrBox: {
    position: "relative",
    display: "grid",
    placeItems: "center",
  },
  qrOverlay: {
    position: "absolute",
    inset: 0,
    display: "grid",
    placeItems: "center",
  },
  codeBlock: { display: "flex", flexDirection: "column", alignItems: "center", gap: 4 },
  code: {
    fontSize: 20,
    lineHeight: "28px",
    fontWeight: 600,
    letterSpacing: "0.1em",
    fontVariantNumeric: "tabular-nums",
    color: colors.strong,
    userSelect: "text",
  },
  codeExpired: { color: colors.hint, textDecorationLine: "line-through" },
  paired: { display: "inline-flex", alignItems: "center", gap: 6 },
  pairedTick: { display: "grid", placeItems: "center", color: colors.ok },
  facts: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    columnGap: 12,
    rowGap: 6,
    width: "100%",
    margin: 0,
    fontSize: 12,
    lineHeight: "18px",
    color: colors.muted,
  },
  fact: { display: "flex", flexDirection: "column", margin: 0, color: colors.ink, userSelect: "text", overflowWrap: "anywhere" },
  note: { width: "100%", margin: 0, fontSize: 12, color: colors.muted },
});
