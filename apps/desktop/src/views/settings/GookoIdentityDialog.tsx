// The person shapes their own Gooko (docs/multi-user.md D12): a name, an avatar (components/AvatarPicker.tsx) and its
// impression (SOUL.md).

import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { TextArea } from "@/components/ui/TextArea";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toaster";
import type { AvatarSpec } from "../../../../../src/protocol.ts";
import type { GookoClient } from "../../client.ts";
import { type AvatarDraft, AvatarPicker, avatarForSave, sameAvatar } from "../../components/AvatarPicker.tsx";
import { useT } from "../../i18n.ts";
import { homeIdOf } from "../../navigation.ts";

interface IdentityReply {
  readonly identity: { readonly name: string; readonly avatar?: AvatarSpec };
  readonly soul: string;
}

export function GookoIdentityDialog({ client, open, onOpenChange }: { client: GookoClient; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT();
  const [name, setName] = useState("");
  const [soul, setSoul] = useState("");
  const [picked, setPicked] = useState<AvatarDraft>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // What the dialog opened with: until it arrives the fields keep their shape, and a change keeps the backdrop from closing.
  const [loaded, setLoaded] = useState<{ readonly name: string; readonly soul: string; readonly avatar?: AvatarSpec } | null>(null);

  const closeRef = useRef(onOpenChange);
  closeRef.current = onOpenChange;
  useEffect(() => {
    if (!open) return;
    setLoaded(null);
    setError("");
    let live = true;
    void client
      .request<IdentityReply>("gooko_identity", { op: "get" })
      .then((reply) => {
        if (!live) return;
        setName(reply.identity.name);
        setSoul(reply.soul);
        setPicked(reply.identity.avatar);
        setLoaded({ name: reply.identity.name, soul: reply.soul, avatar: reply.identity.avatar });
      })
      .catch((reason) => {
        if (!live) return;
        // Nothing to edit without it: say why and close, rather than leave the loading shape up.
        toast.error(reason instanceof Error ? reason.message : String(reason));
        closeRef.current(false);
      });
    return () => {
      live = false;
    };
  }, [open, client]);

  const avatarChanged = loaded !== null && !sameAvatar(picked, loaded.avatar);
  const dirty = loaded !== null && (name !== loaded.name || soul !== loaded.soul || avatarChanged);

  const save = async () => {
    if (!loaded || !name.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const avatar = avatarChanged ? { avatar: await avatarForSave(client, homeIdOf(client.conversations), picked) } : {};
      await client.request<IdentityReply>("gooko_identity", { op: "save", name: name.trim(), soul, ...avatar });
      onOpenChange(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("gookoIdentity.title")}
      size="md"
      closeOnBackdrop={!dirty}
      closeLabel={t("common.close")}
      error={error}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button loading={busy} disabled={!loaded || !name.trim()} onClick={() => void save()}>
            {t("settings.save")}
          </Button>
        </>
      }
    >
      {!loaded ? (
        <Loading label={t("chat.loading")} xstyle={styles.body}>
          <div {...stylex.props(styles.skelField)}>
            <Skeleton width={48} height={12} line />
            <Skeleton width="100%" height={34} radius={8} />
          </div>
          <div>
            <div {...stylex.props(styles.rowHead)}>
              <Skeleton width={56} height={12} line />
              <Skeleton width={72} height={28} radius={7} />
            </div>
            <div {...stylex.props(styles.grid)}>
              {Array.from({ length: 6 }, (_, i) => (
                <Skeleton key={i} width="100%" height="auto" radius={8} xstyle={styles.skelTile} />
              ))}
            </div>
          </div>
          <div {...stylex.props(styles.skelField)}>
            <Skeleton width={120} height={12} line />
            <Skeleton width="100%" height={140} radius={8} />
            <Skeleton width={220} height={10} line />
          </div>
        </Loading>
      ) : (
        <form
          {...stylex.props(styles.body)}
          onSubmit={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
              e.preventDefault();
              void save();
            }
          }}
        >
          <TextField label={t("gookoIdentity.name")} value={name} maxLength={24} onChange={(e) => setName(e.target.value)} />
          <AvatarPicker client={client} owner="main" name={name} seed="gooko" current={loaded.avatar} value={picked} onChange={setPicked} />
          <TextArea
            label={t("gookoIdentity.soul")}
            hint={t("gookoIdentity.soulHint")}
            value={soul}
            minRows={6}
            maxRows={14}
            onChange={(e) => setSoul(e.target.value)}
          />
        </form>
      )}
    </Dialog>
  );
}

const styles = stylex.create({
  body: { display: "flex", flexDirection: "column", gap: 16 },
  rowHead: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 },
  grid: { display: "grid", gridTemplateColumns: "repeat(6, minmax(0, 1fr))", gap: 8 },
  skelField: { display: "grid", gap: 8 },
  skelTile: { aspectRatio: "1" },
});
