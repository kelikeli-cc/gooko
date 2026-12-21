// Modal dialog that requests a fresh 10-minute one-time pairing link & QR code from the server.

import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Tick } from "@/components/ui/floating";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { IconArrowRotateClockwise, IconCheckmark1, IconShield, IconSquareBehindSquare1 } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { colors, radii } from "@/theme/tokens.stylex";
import { type GookoClient, useClient } from "../client.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { pairingErrorMessage, shortFingerprint } from "../pairing.ts";
import { findNewlyPairedDeviceId } from "../views/settings/pairDeviceDiff.ts";
import { QrCode } from "./QrCode.tsx";

interface PairingOffer {
  readonly link: string;
  readonly code: string;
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
          <Button variant="secondary" icon={<Icon icon={IconArrowRotateClockwise} size={14} />} loading={loading} onClick={regenerate}>
            {t("devices.pairRegenerate")}
          </Button>
          <Button onClick={() => onOpenChange(false)}>{t("common.close")}</Button>
        </>
      }
    >
      {loading && !offer ? (
        <Loading label={t("chat.loading")} xstyle={styles.body}>
          <Skeleton width={188} height={188} radius={12} />
          <Skeleton width={220} height={12} line />
          <Skeleton width="100%" height={36} radius={8} />
        </Loading>
      ) : error ? (
        <div {...stylex.props(styles.errorBox)}>
          <p {...stylex.props(sharedStyles.note, sharedStyles.noteError)}>{error}</p>
        </div>
      ) : offer ? (
        <div {...stylex.props(styles.body)}>
          <div {...stylex.props(styles.qrBox)} data-expired={expired || undefined}>
            <QrCode value={offer.link} size={184} label={t("devices.pairQrLabel")} expired={expired} />
            {expired && (
              <div {...stylex.props(styles.qrOverlay)}>
                <Button size="sm" icon={<Icon icon={IconArrowRotateClockwise} size={14} />} onClick={regenerate}>
                  {t("devices.pairRegenerate")}
                </Button>
              </div>
            )}
          </div>

          {pairedDeviceId && (
            <div {...stylex.props(styles.pairedBanner)} role="status">
              <span {...stylex.props(styles.pairedTick)} aria-hidden="true">
                <Tick />
              </span>
              <StatusText tone="ok" dot={false}>
                {t("devices.pairDone")}
              </StatusText>
            </div>
          )}

          <div {...stylex.props(styles.status)}>
            <StatusText tone={expired ? "danger" : remaining < 90_000 ? "warn" : "muted"}>
              {expired ? t("devices.pairExpired") : t("devices.pairExpiresIn", { time: formatCountdown(remaining) })}
            </StatusText>
            <span {...stylex.props(styles.fingerprint)} title={offer.fingerprint}>
              {t("devices.pairSecurityCode")} <span {...stylex.props(sharedStyles.mono)}>{shortFingerprint(offer.fingerprint)}</span>
            </span>
          </div>

          <div {...stylex.props(styles.linkRow)}>
            <code {...stylex.props(sharedStyles.mono, styles.linkText)}>{offer.link}</code>
            <Button
              size="sm"
              variant="secondary"
              icon={<Icon icon={copied ? IconCheckmark1 : IconSquareBehindSquare1} size={14} />}
              disabled={expired}
              onClick={() => void copyLink()}
            >
              <span {...stylex.props(styles.copyLabel)}>
                <span {...stylex.props(styles.copyLabelSlot, copied && styles.copyLabelHidden)} aria-hidden={copied || undefined}>
                  {t("composer.copy")}
                </span>
                <span {...stylex.props(styles.copyLabelSlot, !copied && styles.copyLabelHidden)} aria-hidden={!copied || undefined}>
                  {t("session.copied")}
                </span>
              </span>
            </Button>
          </div>

          {offer.urls.length > 0 && (
            <div {...stylex.props(styles.metaBlock)}>
              <div {...stylex.props(styles.metaLabel)}>{t("devices.pairAddresses")}</div>
              <div {...stylex.props(styles.urlList)}>
                {offer.urls.map((url) => (
                  <code key={url} {...stylex.props(sharedStyles.mono, styles.urlChip)}>
                    {url}
                  </code>
                ))}
              </div>
            </div>
          )}

          <p {...stylex.props(styles.securityNote)}>
            <Icon icon={IconShield} size={14} />
            <span>{t("devices.pairSecurityNote")}</span>
          </p>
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
  status: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    flexWrap: "wrap",
  },
  pairedBanner: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
  },
  pairedTick: {
    display: "grid",
    placeItems: "center",
    color: colors.ok,
  },
  fingerprint: {
    fontSize: 11.5,
    color: colors.muted,
  },
  linkRow: {
    width: "100%",
    display: "flex",
    alignItems: "center",
    gap: 8,
    paddingTop: 6,
    paddingRight: 6,
    paddingBottom: 6,
    paddingLeft: 10,
    borderRadius: radii.md,
    backgroundColor: colors.tray,
    boxShadow: `0 0 0 0.5px ${colors.line}`,
  },
  linkText: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: 11.5,
    color: colors.ink,
  },
  metaBlock: {
    width: "100%",
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  metaLabel: {
    fontSize: 11.5,
    color: colors.muted,
  },
  urlList: {
    display: "flex",
    flexWrap: "wrap",
    gap: 6,
  },
  urlChip: {
    paddingBlock: 2,
    paddingInline: 7,
    borderRadius: radii.xs,
    backgroundColor: colors.chip,
    color: colors.ink,
    fontSize: 11.5,
  },
  securityNote: {
    width: "100%",
    margin: 0,
    display: "flex",
    alignItems: "center",
    gap: 6,
    fontSize: 12,
    color: colors.muted,
  },
  // Reserve the wider of Copy / Copied so clicking Copy never shifts the link beside it.
  copyLabel: {
    display: "grid",
    justifyItems: "center",
  },
  copyLabelSlot: {
    gridArea: "1 / 1",
  },
  copyLabelHidden: {
    visibility: "hidden",
  },
});
