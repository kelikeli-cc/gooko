// Adds a server the assistants reach with SSH, then signs in to it once: its key is shown first and trusted by its
// person, never silently. Opened for one that is there already, it goes straight to the check. Mounted while it is open.
import * as stylex from "@stylexjs/stylex";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Spinner } from "@/components/ui/Spinner";
import { TextField } from "@/components/ui/TextField";
import { colors, typography } from "@/theme/tokens.stylex";
import type { MachineCheck, MachineInfo } from "../../../../../src/protocol.ts";
import type { GookoClient } from "../../client.ts";
import { useHostPlace } from "../../hostPlace.ts";
import { useT } from "../../i18n.ts";
import { errorText, settingsKeys } from "./queries.ts";

interface MachineDialogProps {
  client: GookoClient;
  /** One to check; none to add one. */
  machine: MachineInfo | undefined;
  onClose: () => void;
}

export function MachineDialog({ client, machine, onClose }: MachineDialogProps) {
  const t = useT();
  const queryClient = useQueryClient();
  const { isLocal, host } = useHostPlace(client);
  const [address, setAddress] = useState("");
  const [name, setName] = useState("");

  const checking = useMutation({
    mutationFn: ({ id, trust }: { id: string; trust?: readonly string[] }) =>
      trust ? client.request<MachineCheck>("trust_machine", { id, fingerprints: trust }) : client.request<MachineCheck>("check_machine", { id }),
  });
  // One just added is in the list behind the dialog: once it answers there is nothing more to say.
  const check = (id: string, trust?: readonly string[]) =>
    checking.mutate({ id, trust }, { onSuccess: ({ status }) => status === "ok" && !machine && onClose() });
  const adding = useMutation({
    mutationFn: () => client.request<{ machines: MachineInfo[]; added: string }>("add_machine", { address, name }),
    onSuccess: ({ machines }) => queryClient.setQueryData(settingsKeys.machines, machines),
  });
  const target = machine ?? adding.data?.machines.find(({ id }) => id === adding.data.added);

  const { mutate: firstCheck } = checking;
  const given = machine?.id;
  useEffect(() => {
    if (given) firstCheck({ id: given });
  }, [given, firstCheck]);

  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!adding.isPending && address.trim()) adding.mutate(undefined, { onSuccess: ({ added }) => check(added) });
  };

  const close = (label: "common.cancel" | "common.close") => (
    <Button variant="secondary" onClick={onClose}>
      {t(label)}
    </Button>
  );
  const frame = { open: true, onOpenChange: (open: boolean) => !open && onClose(), size: "md", closeLabel: t("common.close") } as const;

  if (!target)
    return (
      <Dialog
        {...frame}
        closeOnBackdrop={!adding.isPending && !address.trim() && !name.trim()}
        title={t("machines.add")}
        error={adding.error && errorText(adding.error)}
        footer={
          <>
            {close("common.cancel")}
            <Button type="submit" form="add-machine" loading={adding.isPending} disabled={!address.trim()}>
              {t("devices.addPublicUrlConfirm")}
            </Button>
          </>
        }
      >
        <form id="add-machine" {...stylex.props(styles.body)} onSubmit={add}>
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
      </Dialog>
    );

  const { data: answer, error } = checking;
  const key = answer && "fingerprints" in answer ? answer : undefined;
  const changed = key?.status === "changed_key";
  const failure = answer?.status === "failed" ? answer.error : undefined;
  return (
    <Dialog
      {...frame}
      title={t("machines.checkTitle", { name: target.name })}
      footer={
        <>
          {close(key ? "common.cancel" : "common.close")}
          {key && <Button onClick={() => check(target.id, key.fingerprints)}>{t(changed ? "machines.trustNew" : "machines.trust")}</Button>}
          {(error || failure !== undefined) && <Button onClick={() => check(target.id)}>{t("settings.retry")}</Button>}
        </>
      }
    >
      <div {...stylex.props(styles.body, styles.said)} aria-live="polite">
        {key ? (
          <p {...stylex.props(styles.text)}>{t(changed ? "machines.changedKey" : "machines.unknownKey")}</p>
        ) : error ? (
          <p {...stylex.props(styles.text)}>{errorText(error)}</p>
        ) : answer ? (
          <p {...stylex.props(styles.text)}>{t(answer?.status === "ok" ? "machines.works" : "machines.failed")}</p>
        ) : (
          <p {...stylex.props(styles.text, styles.busy)}>
            <Spinner size={14} />
            {t("machines.checking")}
          </p>
        )}
        {/* The computer's own words: its key, or what ssh said. */}
        {(key || failure) && <pre {...stylex.props(styles.detail)}>{key ? key.fingerprints.join("\n") : failure}</pre>}
      </div>
    </Dialog>
  );
}

const styles = stylex.create({
  body: { display: "flex", flexDirection: "column", gap: 16 },
  said: { gap: 10, paddingBottom: 8 },
  text: { margin: 0, color: colors.text, fontSize: 13, lineHeight: "20px" },
  busy: { display: "flex", alignItems: "center", gap: 8 },
  detail: {
    margin: 0,
    paddingBlock: 8,
    paddingInline: 10,
    borderRadius: 8,
    backgroundColor: colors.codeBg,
    color: colors.ink,
    fontFamily: typography.mono,
    fontSize: 12,
    lineHeight: "18px",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
});
