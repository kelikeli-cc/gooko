// Members (owner only): the people on this server, inviting one with a pairing link of their own, renaming, disabling.
// No path here reads a member's content (docs/multi-user.md D2).

import * as stylex from "@stylexjs/stylex";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useCallback, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Avatar } from "@/components/ui/Avatar";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { AlertDialog } from "@/components/ui/Dialog";
import { IconButton } from "@/components/ui/IconButton";
import { DropdownMenu, type DropdownMenuItem } from "@/components/ui/Menu";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowRotateClockwise, IconDotGrid1x3Horizontal, IconPencil, IconPlusLarge, IconQrCode, IconStop } from "@/icons/central";
import type { GookoClient } from "../../client.ts";
import { PairDeviceDialog } from "../../components/PairDeviceDialog.tsx";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { ago } from "../../time.ts";
import { errorText, settingsKeys } from "./queries.ts";
import { SettingsPageHeader } from "./SettingsHeader.tsx";
import { AvatarListSkeleton } from "./SettingsSkeletons.tsx";
import { settingsStyles } from "./settings.styles.ts";

interface MemberInfo {
  readonly id: string;
  readonly name: string;
  readonly role: "owner" | "member";
  readonly status: "invited" | "active" | "disabled";
  readonly createdAt: number;
  readonly devices: number;
  readonly lastSeenAt: number | null;
}

const fail = (reason: unknown) => toast.error(reason instanceof Error ? reason.message : String(reason));

type Editing = { readonly kind: "new" } | { readonly kind: "rename"; readonly id: string };

export function MembersSettingsSection({ client }: { client: GookoClient }) {
  const t = useT();
  const queryClient = useQueryClient();
  const membersQuery = useQuery({
    queryKey: settingsKeys.members,
    queryFn: async () => (await client.request<{ members: MemberInfo[] }>("members", { op: "list" })).members,
  });
  const members = membersQuery.data;
  const loadError = membersQuery.isError ? errorText(membersQuery.error) : undefined;
  const [editing, setEditing] = useState<Editing>();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [inviting, setInviting] = useState<MemberInfo>();
  const [disabling, setDisabling] = useState<MemberInfo>();

  // Every change answers with the whole list.
  const run = useCallback(
    async (params: Record<string, unknown>) => {
      const result = await client.request<{ members: MemberInfo[] }>("members", params);
      queryClient.setQueryData(settingsKeys.members, result.members);
      void queryClient.cancelQueries({ queryKey: settingsKeys.members });
      return result.members;
    },
    [client, queryClient],
  );

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || busy || !editing) return;
    setBusy(true);
    try {
      if (editing.kind === "new") {
        const before = new Set((members ?? []).map((m) => m.id));
        const next = await run({ op: "create", name: trimmed });
        // The new member's invite opens right away; the link pairs a device of theirs.
        // The list shown may be from the last visit: of the people it lacks, the newest is the one just made.
        const added = next.filter((m) => !before.has(m.id)).sort((a, b) => b.createdAt - a.createdAt);
        setInviting(added[0]);
      } else {
        await run({ op: "rename", id: editing.id, name: trimmed });
      }
      setEditing(undefined);
      setName("");
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy(false);
    }
  };

  const status = (member: MemberInfo) =>
    member.role === "owner" ? (
      <StatusText dot={false}>{t("members.you")}</StatusText>
    ) : member.status === "invited" ? (
      <Badge tone="warning">{t("members.invited")}</Badge>
    ) : member.status === "disabled" ? (
      <Badge>{t("members.disabled")}</Badge>
    ) : null;

  const meta = (member: MemberInfo) =>
    member.status === "invited"
      ? t("members.invitedHint")
      : member.lastSeenAt
        ? t("members.meta", { count: member.devices, seen: ago(member.lastSeenAt) })
        : t("members.metaDevices", { count: member.devices });

  const menu = (member: MemberInfo): DropdownMenuItem[] => [
    { label: t("members.pairDevice"), icon: <Icon icon={IconQrCode} size={14} />, onSelect: () => setInviting(member) },
    { label: t("members.rename"), icon: <Icon icon={IconPencil} size={14} />, onSelect: () => startRename(member) },
    { label: t("members.disable"), icon: <Icon icon={IconStop} size={14} />, danger: true, divider: true, onSelect: () => setDisabling(member) },
  ];

  const startRename = (member: MemberInfo) => {
    setEditing({ kind: "rename", id: member.id });
    setName(member.name);
  };

  const nameForm = (key: string, divided: boolean) => (
    <form
      key={key}
      {...stylex.props(settingsStyles.row, divided && settingsStyles.rowDivider, settingsStyles.rootForm)}
      onSubmit={(e) => void submit(e)}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !busy) {
          e.preventDefault();
          setEditing(undefined);
        }
      }}
    >
      <TextField
        size="sm"
        xstyle={[settingsStyles.field, settingsStyles.fieldGrow]}
        aria-label={t("members.name")}
        placeholder={t("members.namePlaceholder")}
        value={name}
        maxLength={40}
        autoFocus
        onChange={(e) => setName(e.target.value)}
      />
      <span {...stylex.props(settingsStyles.control)}>
        <Button size="md" variant="secondary" type="button" disabled={busy} onClick={() => setEditing(undefined)}>
          {t("common.cancel")}
        </Button>
        <Button size="md" type="submit" loading={busy} disabled={!name.trim()}>
          {editing?.kind === "new" ? t("members.inviteAction") : t("settings.save")}
        </Button>
      </span>
    </form>
  );

  return (
    <>
      <SettingsPageHeader
        title={t("settings.members")}
        description={t("members.sub")}
        action={
          <Button
            size="sm"
            variant="secondary"
            icon={<Icon icon={IconPlusLarge} size={14} />}
            disabled={editing?.kind === "new"}
            onClick={() => {
              setEditing({ kind: "new" });
              setName("");
            }}
          >
            {t("members.invite")}
          </Button>
        }
      />

      {!members && loadError ? (
        <section {...stylex.props(settingsStyles.card)}>
          <div {...stylex.props(settingsStyles.row)}>
            <span {...stylex.props(settingsStyles.label)}>
              <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.loadFailed")}</b>
              <small {...stylex.props(settingsStyles.labelDesc, settingsStyles.errorText)}>{loadError}</small>
            </span>
            <Button size="sm" variant="secondary" onClick={() => void membersQuery.refetch()}>
              {t("settings.retry")}
            </Button>
          </div>
        </section>
      ) : !members ? (
        <AvatarListSkeleton label={t("chat.loading")} />
      ) : (
        <section {...stylex.props(settingsStyles.card, settingsStyles.headFirst)} aria-label={t("settings.members")}>
          {members.map((member, i) =>
            editing?.kind === "rename" && editing.id === member.id ? (
              nameForm(member.id, i > 0)
            ) : (
              <div key={member.id} {...stylex.props(settingsStyles.row, i > 0 && settingsStyles.rowDivider)}>
                <span {...stylex.props(settingsStyles.rowMain)}>
                  <Avatar name={member.name} seed={member.id} size={24} />
                  <span {...stylex.props(settingsStyles.label, member.status === "disabled" && settingsStyles.labelOff)}>
                    <b {...stylex.props(settingsStyles.labelTitle)}>
                      {member.name}
                      {status(member)}
                    </b>
                    <small {...stylex.props(settingsStyles.labelDesc)}>{meta(member)}</small>
                  </span>
                </span>
                <span {...stylex.props(settingsStyles.control)}>
                  {member.role === "owner" ? (
                    <Tooltip content={t("members.rename")}>
                      <IconButton icon={IconPencil} size="sm" label={t("members.rename")} title="" onClick={() => startRename(member)} />
                    </Tooltip>
                  ) : member.status === "disabled" ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<Icon icon={IconArrowRotateClockwise} size={14} />}
                      onClick={() => void run({ op: "enable", id: member.id }).catch(fail)}
                    >
                      {t("members.enable")}
                    </Button>
                  ) : (
                    <>
                      {member.status === "invited" && (
                        <Button size="sm" variant="secondary" icon={<Icon icon={IconQrCode} size={14} />} onClick={() => setInviting(member)}>
                          {t("members.inviteLink")}
                        </Button>
                      )}
                      <DropdownMenu
                        aria-label={t("session.more")}
                        align="end"
                        items={menu(member)}
                        trigger={({ triggerProps }) => (
                          <Tooltip content={t("session.more")} side="bottom">
                            <IconButton icon={IconDotGrid1x3Horizontal} size="sm" label={t("session.more")} title="" {...triggerProps} />
                          </Tooltip>
                        )}
                      />
                    </>
                  )}
                </span>
              </div>
            ),
          )}
          {editing?.kind === "new" && nameForm("new", members.length > 0)}
        </section>
      )}

      <PairDeviceDialog
        open={Boolean(inviting)}
        onOpenChange={(open) => {
          if (!open) {
            setInviting(undefined);
            void run({ op: "list" }).catch(() => undefined);
          }
        }}
        client={client}
        {...(inviting ? { member: { id: inviting.id, name: inviting.name } } : {})}
      />
      <AlertDialog
        open={Boolean(disabling)}
        onOpenChange={(open) => !open && setDisabling(undefined)}
        title={t("members.disableTitle", { name: disabling?.name ?? "" })}
        description={t("members.disableDesc")}
        cancelLabel={t("common.cancel")}
        confirmLabel={t("members.disable")}
        danger
        onConfirm={async () => {
          if (disabling) await run({ op: "disable", id: disabling.id });
        }}
      />
    </>
  );
}
