// The model step while no one is signed in: the plans people have, each one click from its sign-in, then every other
// provider and API keys behind the last row. A host that already has Pi sign-ins offers those first.

import * as stylex from "@stylexjs/stylex";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { toast } from "@/components/ui/Toaster";
import { IconChevronRightMedium, IconConsole, IconKey1 } from "@/icons/central";
import { colors, layout, motion, radii, shadows } from "@/theme/tokens.stylex";
import type { GookoClient } from "../../client.ts";
import { ProviderMark } from "../../components/ProviderMark.tsx";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { ModelLoginDialog } from "../settings/ModelLoginDialog.tsx";
import { type ModelAuthList, type ModelProvider, planName } from "../settings/modelAuthTypes.ts";
import { errorText, settingsKeys } from "../settings/queries.ts";
import { CardSkeleton } from "../settings/SettingsSkeletons.tsx";
import { featuredSignIns } from "./featuredSignIns.ts";

export function SignInChoices({ client, onChanged }: { client: GookoClient; onChanged: () => void }) {
  const t = useT();
  const queryClient = useQueryClient();
  const listQuery = useQuery({
    queryKey: settingsKeys.modelAuth,
    queryFn: () => client.request<ModelAuthList>("model_auth", { action: "list" }),
  });
  const list = listQuery.data;
  /** The sign-in dialog: on this provider's account right away, or on the whole list. */
  const [dialog, setDialog] = useState<{ provider?: ModelProvider }>();
  const linkPi = useMutation({
    mutationFn: () => client.request<Partial<ModelAuthList>>("model_auth", { action: "link_pi" }),
    onSuccess: (next) => {
      queryClient.setQueryData<ModelAuthList>(settingsKeys.modelAuth, (prev) => (prev ? { ...prev, ...next } : prev));
      onChanged();
    },
    onError: (reason) => toast.error(errorText(reason)),
  });

  if (!list) {
    if (!listQuery.isError) return <CardSkeleton rows={4} variant="list" label={t("chat.loading")} />;
    return (
      <div {...stylex.props(styles.list, styles.failed)}>
        <span {...stylex.props(styles.text)}>
          <span {...stylex.props(styles.title)}>{t("modelAuth.loadFailed")}</span>
          <span {...stylex.props(styles.desc)}>{errorText(listQuery.error)}</span>
        </span>
        <Button size="sm" variant="secondary" onClick={() => void listQuery.refetch()}>
          {t("settings.retry")}
        </Button>
      </div>
    );
  }

  return (
    <>
      <div {...stylex.props(styles.list)}>
        {list.piLink.available && !list.piLink.linked && (
          <Choice
            mark={<Icon icon={IconConsole} size={18} />}
            title={t("setup.signInPi")}
            description={t("setup.signInPiHint")}
            busy={linkPi.isPending}
            disabled={linkPi.isPending}
            onClick={() => linkPi.mutate()}
          />
        )}
        {featuredSignIns(list.providers).map((provider) => (
          <Choice
            key={provider.id}
            mark={<ProviderMark provider={provider.id} size={18} />}
            title={t("modelAuth.signInWith", { name: planName(provider) ?? provider.name })}
            disabled={linkPi.isPending}
            onClick={() => setDialog({ provider })}
          />
        ))}
        <Choice mark={<Icon icon={IconKey1} size={18} />} title={t("setup.signInOther")} disabled={linkPi.isPending} onClick={() => setDialog({})} />
      </div>
      {dialog && (
        <ModelLoginDialog
          client={client}
          providers={list.providers}
          initial={dialog.provider}
          startWith={dialog.provider ? "oauth" : undefined}
          onClose={() => setDialog(undefined)}
          onSignedIn={() => {
            void listQuery.refetch();
            onChanged();
          }}
        />
      )}
    </>
  );
}

function Choice({
  mark,
  title,
  description,
  busy = false,
  disabled,
  onClick,
}: {
  mark: ReactNode;
  title: string;
  description?: string;
  busy?: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" data-shot="ob-sign-in" disabled={disabled} onClick={onClick} {...stylex.props(styles.row)}>
      <span {...stylex.props(styles.mark)} aria-hidden="true">
        {mark}
      </span>
      <span {...stylex.props(styles.text)}>
        <span {...stylex.props(styles.title)}>{title}</span>
        {description && <span {...stylex.props(styles.desc)}>{description}</span>}
      </span>
      {busy ? <Spinner size={13} /> : <Icon icon={IconChevronRightMedium} size={14} className={stylex.props(styles.chevron).className} />}
    </button>
  );
}

const styles = stylex.create({
  list: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
  },
  failed: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingBlock: 10,
    paddingInline: 14,
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: 14,
    width: "100%",
    minHeight: 56,
    paddingBlock: 8,
    paddingInline: 12,
    borderWidth: 0,
    borderRadius: radii.md,
    backgroundColor: { default: colors.tray, ":hover:not(:disabled)": colors.trayHover },
    color: colors.strong,
    textAlign: "start",
    transitionProperty: "background-color",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  mark: {
    display: "grid",
    flexShrink: 0,
    placeItems: "center",
    width: 36,
    height: 36,
    borderRadius: radii.sm,
    backgroundColor: colors.card,
    boxShadow: shadows.card,
    color: colors.ink,
  },
  text: { display: "flex", flexDirection: "column", gap: 1, flex: 1, minWidth: 0 },
  title: { fontSize: 14, lineHeight: "20px", fontWeight: 500, color: colors.strong, overflowWrap: "anywhere" },
  desc: { fontSize: 12.5, lineHeight: "18px", color: colors.muted, overflowWrap: "anywhere" },
  chevron: { flexShrink: 0, color: colors.hint },
});
