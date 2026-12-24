// Adds a server the assistants reach with SSH, then signs in to it once: its key is shown first and trusted by its
// person, never silently. Opened for one that is there already, it goes straight to the check.
import * as stylex from "@stylexjs/stylex";
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Spinner } from "@/components/ui/Spinner";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toaster";
import { colors, typography } from "@/theme/tokens.stylex";
import type { MachineCheck, MachineInfo } from "../../../../../src/protocol.ts";
import type { GookoClient } from "../../client.ts";
import { useHostPlace } from "../../hostPlace.ts";
import { useT } from "../../i18n.ts";
import { errorText, settingsKeys } from "./queries.ts";

interface MachineDialogProps {
  client: GookoClient;
  open: boolean;
  /** One to check; none to add one. */
  machine: MachineInfo | undefined;
  onOpenChange: (open: boolean) => void;
}

type KeyToTrust = Extract<MachineCheck, { fingerprints: readonly string[] }>;

export function MachineDialog({ client, open, machine, onOpenChange }: MachineDialogProps) {
  const t = useT();
  const queryClient = useQueryClient();
  const { isLocal, host } = useHostPlace(client);
  const [address, setAddress] = useState("");
  const [name, setName] = useState("");
  const [added, setAdded] = useState<MachineInfo>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [key, setKey] = useState<KeyToTrust>();
  const target = machine ?? added;
  /** Counts the openings: an answer to an earlier one says nothing here. */
  const openingRef = useRef(0);

  /** Runs a check, or what ends in one, and shows what came of it. */
  const run = async (of: MachineInfo, ask: () => Promise<MachineCheck>) => {
    const opening = openingRef.current;
    setBusy(true);
    setError("");
    setKey(undefined);
    try {
      const result = await ask();
      if (opening !== openingRef.current) return;
      if (result.status === "failed") setError(result.error);
      else if (result.status !== "ok") setKey(result);
      else {
        toast.success(t("machines.works", { name: of.name }));
        onOpenChange(false);
      }
    } catch (reason) {
      if (opening === openingRef.current) setError(errorText(reason));
    } finally {
      if (opening === openingRef.current) setBusy(false);
    }
  };
  const check = (of: MachineInfo) => run(of, () => client.request<MachineCheck>("check_machine", { id: of.id }));

  const checkRef = useRef(check);
  checkRef.current = check;
  useEffect(() => {
    openingRef.current += 1;
    if (!open) return;
    setAddress("");
    setName("");
    setAdded(undefined);
    setBusy(false);
    setError("");
    setKey(undefined);
    if (machine) void checkRef.current(machine);
  }, [open, machine]);

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !address.trim()) return;
    const opening = openingRef.current;
    setBusy(true);
    setError("");
    try {
      const reply = await client.request<{ machines: MachineInfo[]; added: string }>("add_machine", { address, name });
      queryClient.setQueryData(settingsKeys.machines, reply.machines);
      const made = reply.machines.find((one) => one.id === reply.added);
      if (opening !== openingRef.current || !made) return;
      setAdded(made);
      await check(made);
    } catch (reason) {
      if (opening !== openingRef.current) return;
      setError(errorText(reason));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={target ? t("machines.checkTitle", { name: target.name }) : t("machines.add")}
      size="md"
      closeLabel={t("common.close")}
      error={error}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            {t(target ? "common.close" : "common.cancel")}
          </Button>
          {!target ? (
            <Button type="submit" form="add-machine" loading={busy} disabled={!address.trim()}>
              {t("devices.addPublicUrlConfirm")}
            </Button>
          ) : key ? (
            <Button
              loading={busy}
              onClick={() => void run(target, () => client.request<MachineCheck>("trust_machine", { id: target.id, fingerprints: key.fingerprints }))}
            >
              {t(key.status === "changed_key" ? "machines.trustNew" : "machines.trust")}
            </Button>
          ) : (
            <Button loading={busy} onClick={() => void check(target)}>
              {t("settings.retry")}
            </Button>
          )}
        </>
      }
    >
      {!target ? (
        <form id="add-machine" {...stylex.props(styles.body)} onSubmit={(event) => void add(event)}>
          <TextField
            label={t("machines.address")}
            hint={isLocal ? t("machines.addressHint") : t("machines.addressHintRemote", { host })}
            placeholder="host.local"
            value={address}
            maxLength={200}
            autoFocus
            spellCheck={false}
            onChange={(event) => setAddress(event.target.value)}
          />
          <TextField label={t("machines.name")} hint={t("machines.nameHint")} value={name} maxLength={60} onChange={(event) => setName(event.target.value)} />
        </form>
      ) : key ? (
        <div {...stylex.props(styles.body)}>
          <p {...stylex.props(styles.text)}>{t(key.status === "changed_key" ? "machines.changedKey" : "machines.unknownKey")}</p>
          <div {...stylex.props(styles.keys)}>
            {key.fingerprints.map((fingerprint) => (
              <span key={fingerprint}>{fingerprint}</span>
            ))}
          </div>
        </div>
      ) : (
        <p {...stylex.props(styles.text, styles.state)}>
          {busy && <Spinner size={14} />}
          {t(busy ? "machines.checking" : "machines.failed")}
        </p>
      )}
    </Dialog>
  );
}

const styles = stylex.create({
  body: { display: "flex", flexDirection: "column", gap: 16 },
  text: { margin: 0, color: colors.text, fontSize: 13, lineHeight: "20px" },
  state: { display: "flex", alignItems: "center", gap: 8 },
  keys: { display: "grid", gap: 6, color: colors.ink, fontFamily: typography.mono, fontSize: 12, lineHeight: "18px", overflowWrap: "anywhere" },
});
