// The getting-started guide at the foot of the sidebar, for someone the server gives one (src/setup/onboarding.ts):
// a model (the owner), who they are, a first project, a first task. Steps tick off as they happen anywhere, on any of
// their devices, and stay ticked; closing it closes it everywhere. Settings' checklist still lists skipped setup steps.

import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Card, CardHeader } from "@/components/ui/Card";
import { Tick } from "@/components/ui/floating";
import { IconButton } from "@/components/ui/IconButton";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconChevronDownMedium, IconChevronRightMedium, IconCrossMedium } from "@/icons/central";
import { colors, layout, motion, radii } from "@/theme/tokens.stylex";
import { type GookoClient, useClient } from "../../client.ts";
import { useGookoIdentity } from "../../components/GookoIdentity.tsx";
import { type PlainMessageKey, useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import type { Page } from "../../navigation.ts";
import { setupQuery } from "../settings/queries.ts";
import { type GuideStepId, guideSteps } from "./guideSteps.ts";
import { reopenSetup } from "./setupSteps.ts";
import { useDismissOnboarding, useOnboarding } from "./useOnboarding.ts";

const OPEN_KEY = "gooko.guideOpen";

const STEP_LABELS: Record<Exclude<GuideStepId, "profile">, PlainMessageKey> = {
  model: "setup.modelTitle",
  project: "guide.step.project",
  task: "guide.step.task",
};

const styles = stylex.create({
  card: { paddingBlock: 10, paddingInline: 10, gap: 8, marginBottom: 6 },
  toggle: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: "inherit",
    fontSize: "inherit",
    fontWeight: "inherit",
    textAlign: "start",
  },
  chevron: { flexShrink: 0, color: colors.hint },
  count: { fontSize: 11.5, fontWeight: 400, color: colors.muted, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" },
  track: { height: 3, borderRadius: radii.pill, backgroundColor: colors.chip, overflow: "hidden" },
  fill: {
    height: "100%",
    borderRadius: radii.pill,
    backgroundColor: colors.accent,
    transformOrigin: "left center",
    transitionProperty: "transform",
    transitionDuration: motion.panel,
    transitionTimingFunction: layout.ease,
  },
  list: { display: "flex", flexDirection: "column", gap: 1, margin: 0, padding: 0, listStyleType: "none" },
  row: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    width: "100%",
    minHeight: 28,
    paddingBlock: 4,
    paddingInline: 6,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    color: colors.text,
    fontSize: 12.5,
    textAlign: "start",
    transitionProperty: "background-color",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  rowDone: { backgroundColor: "transparent", color: colors.muted },
  mark: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: 16,
    height: 16,
    borderRadius: "50%",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.lineStrong,
  },
  markDone: { borderColor: colors.button, backgroundColor: colors.button, color: colors.onButton },
  label: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  optional: { display: "flex", flexDirection: "column", gap: 2, paddingInline: 6, fontSize: 11.5, color: colors.muted },
  links: { display: "flex", flexWrap: "wrap", columnGap: 12, rowGap: 2 },
  link: {
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    fontSize: "inherit",
    color: { default: colors.muted, ":hover": colors.text },
    transitionProperty: "color",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
});

interface Props {
  client: GookoClient;
  onPage: (page: Page) => void;
  onNewTask: () => void;
  onAddProject: () => void;
}

export function GettingStartedCard({ client, onPage, onNewTask, onAddProject }: Props) {
  const t = useT();
  const { name } = useGookoIdentity();
  const onboarding = useOnboarding(client);
  const dismiss = useDismissOnboarding(client);
  const owner = useClient(client, () => client.selfInfo?.user?.role === "owner");
  const hasProjects = useClient(client, () => client.projects.length > 0);
  const hasTask = useClient(client, () => client.tasks.length > 0 || client.conversations.some((c) => c.kind === "session"));
  const mainId = useClient(client, () => client.conversations.find((c) => c.kind === "main")?.id);
  const { data: setup } = useQuery({ ...setupQuery(client), enabled: owner && Boolean(onboarding?.eligible && !onboarding.dismissed), retry: false });
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) !== "0");
  if (!onboarding?.eligible || onboarding.dismissed) return null;

  const steps = guideSteps(onboarding, { owner, setup, hasProjects, hasTask });
  const done = steps.filter((s) => s.done).length;
  const allDone = done === steps.length;
  const toggle = () => {
    localStorage.setItem(OPEN_KEY, open ? "0" : "1");
    setOpen(!open);
  };
  const go: Record<GuideStepId, () => void> = {
    model: () => {
      if (setup?.skipped.includes("model"))
        void client
          .request("setup_skip", { step: "model", skip: false })
          .then(reopenSetup, (reason) => client.showError(reason instanceof Error ? reason.message : String(reason)));
      else onPage({ kind: "settings", section: "models" });
    },
    profile: () => mainId && onPage({ kind: "conversation", id: mainId }),
    project: () => onAddProject(),
    task: () => onNewTask(),
  };

  return (
    <Card as="section" aria-label={t("guide.title")} xstyle={styles.card}>
      <CardHeader
        titleAs="p"
        title={
          allDone ? (
            // Nothing left to open: the title says so, and closing is all there is to do.
            <span {...stylex.props(styles.toggle)}>
              <span>{t("guide.done")}</span>
              <span {...stylex.props(styles.count)}>{t("guide.progress", { done, total: steps.length })}</span>
            </span>
          ) : (
            <button type="button" aria-expanded={open} {...stylex.props(styles.toggle)} onClick={toggle}>
              <Icon icon={open ? IconChevronDownMedium : IconChevronRightMedium} size={11} className={stylex.props(styles.chevron).className} />
              <span>{t("guide.title")}</span>
              <span {...stylex.props(styles.count)}>{t("guide.progress", { done, total: steps.length })}</span>
            </button>
          )
        }
        action={
          <Tooltip content={t("guide.dismiss")}>
            <IconButton title="" icon={IconCrossMedium} size="sm" label={t("guide.dismiss")} disabled={dismiss.isPending} onClick={() => dismiss.mutate()} />
          </Tooltip>
        }
      />
      <div
        {...stylex.props(styles.track)}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={steps.length}
        aria-valuenow={done}
        aria-label={t("guide.progress", { done, total: steps.length })}
      >
        <div {...stylex.props(styles.fill)} style={{ transform: `scaleX(${done / steps.length})` }} />
      </div>
      {open && !allDone && (
        <>
          <ul {...stylex.props(styles.list)}>
            {steps.map((step) => (
              <li key={step.id}>
                <button type="button" disabled={step.done} {...stylex.props(styles.row, step.done && styles.rowDone)} onClick={go[step.id]}>
                  <span {...stylex.props(styles.mark, step.done && styles.markDone)} aria-hidden="true">
                    {step.done && <Tick />}
                  </span>
                  <span {...stylex.props(styles.label)}>{step.id === "profile" ? t("guide.step.profile", { name }) : t(STEP_LABELS[step.id])}</span>
                </button>
              </li>
            ))}
          </ul>
          <div {...stylex.props(styles.optional)}>
            <span>{t("guide.optional")}</span>
            <span {...stylex.props(styles.links)}>
              {owner && (
                <button type="button" {...stylex.props(styles.link)} onClick={() => onPage({ kind: "settings", section: "automation" })}>
                  {t("settings.automation")}
                </button>
              )}
              <button type="button" {...stylex.props(styles.link)} onClick={() => onPage({ kind: "settings", section: "devices" })}>
                {t("guide.opt.devices")}
              </button>
            </span>
          </div>
        </>
      )}
    </Card>
  );
}
