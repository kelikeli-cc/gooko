// The getting-started guide at the foot of the sidebar, for someone the server gives one (src/setup/onboarding.ts):
// a model (the owner), who they are, a first project, a first task. Steps tick off as they happen anywhere, on any of
// their devices, and stay ticked; closing it closes it everywhere. Settings' checklist still lists skipped setup steps.

import * as stylex from "@stylexjs/stylex";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Card, CardHeader } from "@/components/ui/Card";
import { Fold, FoldChevron } from "@/components/ui/Fold";
import { Tick } from "@/components/ui/floating";
import { IconButton } from "@/components/ui/IconButton";
import { Progress } from "@/components/ui/Progress";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconCheckCircle2, IconChevronRightMedium, IconCrossMedium, IconGlobe2, IconImac } from "@/icons/central";
import { rowHoverMarker } from "@/theme/markers.stylex";
import { colors, focusRing, fontSize, layout, lineHeight, motion, radii } from "@/theme/tokens.stylex";
import { type GookoClient, useClient } from "../../client.ts";
import { useGookoIdentity } from "../../components/GookoIdentity.tsx";
import { type PlainMessageKey, useT } from "../../i18n.ts";
import { Icon, type IconComponent } from "../../icon.tsx";
import type { Page } from "../../navigation.ts";
import { settingsKeys, setupQuery } from "../settings/queries.ts";
import { type GuideStepId, guideSteps, modelReady } from "./guideSteps.ts";
import { ProjectFolderDialog } from "./ProjectFolderDialog.tsx";
import { reopenSetup } from "./setupSteps.ts";
import { useDismissOnboarding, useOnboarding } from "./useOnboarding.ts";

const OPEN_KEY = "gooko.guideOpen";

const STEP_LABELS: Record<Exclude<GuideStepId, "profile">, PlainMessageKey> = {
  model: "setup.modelTitle",
  project: "guide.step.project",
  task: "guide.step.task",
};

/** Why the step to do now is worth doing, shown under it while the card is closed. */
const STEP_WHY: Record<GuideStepId, "guide.why.model" | "guide.why.profile" | "guide.why.project" | "guide.why.task"> = {
  model: "guide.why.model",
  profile: "guide.why.profile",
  project: "guide.why.project",
  task: "guide.why.task",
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
  chevron: { color: colors.hint },
  doneIcon: { flexShrink: 0, color: colors.ok },
  count: {
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    fontWeight: 400,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  // Closed, it takes no room: not even the card's gap before it.
  foldClosed: { marginTop: -8 },
  foldInner: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
  },
  list: { display: "flex", flexDirection: "column", gap: 2, margin: 0, padding: 0, listStyleType: "none" },
  row: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    width: "100%",
    minHeight: 26,
    paddingBlock: 2,
    paddingInline: 6,
    borderWidth: 0,
    borderRadius: radii.sm,
    outlineOffset: focusRing.inside,
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    color: colors.text,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    textAlign: "start",
    transitionProperty: "background-color",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  rowDone: { backgroundColor: "transparent", color: colors.muted },
  rowNext: { color: colors.strong, fontWeight: 500 },
  rowOptional: { color: colors.muted },
  // A chevron says a row opens something: always on the step to do now, on hover for the rest.
  rowChevron: {
    flexShrink: 0,
    marginInlineStart: "auto",
    color: colors.hint,
    opacity: { default: 0, [stylex.when.ancestor(":hover", rowHoverMarker)]: 1 },
    transitionProperty: "opacity",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  chevronShown: { opacity: 1 },
  // The one step to do now, with why: what the closed card is for.
  next: {
    display: "flex",
    alignItems: "flex-start",
    gap: 8,
    width: "100%",
    paddingBlock: 8,
    paddingInline: 8,
    borderWidth: "0.5px",
    borderStyle: "solid",
    borderColor: colors.line,
    borderRadius: radii.sm,
    backgroundColor: { default: colors.tray, ":hover": colors.hover },
    color: colors.text,
    textAlign: "start",
    transitionProperty: "background-color",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  // Both in the middle of the title's line, 20 px high: (20 − 14) / 2 for the circle, (20 − 12) / 2 for the chevron.
  nextMark: { marginTop: 3 },
  nextText: { display: "flex", flexDirection: "column", gap: 2, minWidth: 0, flex: 1 },
  nextTitle: { fontSize: fontSize.body, lineHeight: lineHeight.body, fontWeight: 500, color: colors.strong },
  nextWhy: { fontSize: fontSize.small, lineHeight: lineHeight.small, color: colors.muted },
  nextChevron: { marginTop: 4 },
  mark: {
    position: "relative",
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: 14,
    height: 14,
    borderRadius: "50%",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.faint,
  },
  markNext: { borderColor: colors.strong },
  markDone: { borderColor: colors.button, backgroundColor: colors.button, color: colors.onButton },
  // Optional: where it leads, as in the settings' sidebar; no circle, since nothing there is ticked off.
  optionalIcon: { flexShrink: 0, color: colors.muted },
  // The tick's 14 px box laid over the whole circle, border included, so it sits in its middle; drawn a little smaller.
  tick: { position: "absolute", inset: -1, display: "grid", placeItems: "center", transform: "scale(0.78)" },
  label: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  optional: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    paddingTop: 6,
    borderTopWidth: "0.5px",
    borderTopStyle: "solid",
    borderTopColor: colors.line,
  },
  optionalHead: { paddingInline: 6, paddingBottom: 2, fontSize: fontSize.small, lineHeight: lineHeight.small, color: colors.muted },
});

interface Props {
  client: GookoClient;
  onPage: (page: Page) => void;
  onNewTask: (project?: string) => void;
  onAddProject: () => void;
}

export function GettingStartedCard({ client, onPage, onNewTask, onAddProject }: Props) {
  const t = useT();
  const { name } = useGookoIdentity();
  const onboarding = useOnboarding(client);
  const dismiss = useDismissOnboarding(client);
  const owner = useClient(client, () => client.selfInfo?.user?.role === "owner");
  const hasProjects = useClient(client, () => client.projects.length > 0);
  // The project just added: with one there is nothing to choose.
  const onlyProject = useClient(client, () => (client.projects.length === 1 ? client.projects[0]?.id : undefined));
  const hasTask = useClient(client, () => client.tasks.length > 0 || client.conversations.some((c) => c.kind === "session"));
  const mainId = useClient(client, () => client.conversations.find((c) => c.kind === "main")?.id);
  const { data: setup } = useQuery({ ...setupQuery(client), enabled: owner && Boolean(onboarding?.eligible && !onboarding.dismissed), retry: false });
  // The first answer proves the model, wherever it was signed in to.
  const answering = useClient(client, () => client.conversations.some((c) => c.running));
  const queryClient = useQueryClient();
  const proven = !setup || modelReady(setup);
  // biome-ignore lint/correctness/useExhaustiveDependencies: when a turn ends
  useEffect(() => {
    if (!answering && !proven) void queryClient.invalidateQueries({ queryKey: settingsKeys.setup });
  }, [answering]);
  // Closed by default: the card shows the one step to do now; opening it lists every step and the optional ones.
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) === "1");
  const [pickingProject, setPickingProject] = useState(false);
  if (!onboarding?.eligible || onboarding.dismissed) return null;

  const steps = guideSteps(onboarding, { owner, setup, hasProjects, hasTask });
  const done = steps.filter((s) => s.done).length;
  const allDone = done === steps.length;
  // The step to do now reads stronger than the rest, so the list points somewhere.
  const nextId = steps.find((s) => !s.done)?.id;
  const stepLabel = (id: GuideStepId) => (id === "profile" ? t("guide.step.profile", { name }) : t(STEP_LABELS[id]));
  const canAskAssistant = Boolean(mainId && (!owner || proven));
  const toggle = () => {
    localStorage.setItem(OPEN_KEY, open ? "0" : "1");
    setOpen(!open);
  };
  const go: Record<GuideStepId, () => void> = {
    model: () => {
      if (setup?.skipped.includes("model"))
        void client
          .request("setup.setSkipped", { step: "model", skip: false })
          .then(reopenSetup, (reason) => client.showError(reason instanceof Error ? reason.message : String(reason)));
      // Signed in but never tested: setup goes on from there.
      else if (setup?.steps.includes("test")) reopenSetup();
      else onPage({ kind: "settings", section: "models" });
    },
    profile: () => mainId && onPage({ kind: "conversation", id: mainId }),
    project: () => (canAskAssistant ? setPickingProject(true) : onAddProject()),
    task: () => onNewTask(onlyProject),
  };

  const optional: { section: "automation" | "devices"; label: PlainMessageKey; icon: IconComponent }[] = [
    ...(owner ? [{ section: "automation" as const, label: "settings.automation" as const, icon: IconGlobe2 }] : []),
    { section: "devices", label: "guide.opt.devices", icon: IconImac },
  ];
  const optionalLinks = (
    <div {...stylex.props(styles.optional)}>
      <span {...stylex.props(styles.optionalHead)}>{t("guide.optional")}</span>
      <ul {...stylex.props(styles.list)}>
        {optional.map((item) => (
          <li key={item.section}>
            <button
              type="button"
              {...stylex.props(styles.row, rowHoverMarker, styles.rowOptional)}
              onClick={() => onPage({ kind: "settings", section: item.section })}
            >
              <Icon icon={item.icon} size={14} className={stylex.props(styles.optionalIcon).className} />
              <span {...stylex.props(styles.label)}>{t(item.label)}</span>
              <Icon icon={IconChevronRightMedium} size={12} className={stylex.props(styles.rowChevron).className} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );

  return (
    <Card as="section" aria-label={t("guide.title")} xstyle={styles.card}>
      <CardHeader
        titleAs="p"
        title={
          <button type="button" aria-expanded={open} {...stylex.props(styles.toggle)} onClick={toggle}>
            <FoldChevron open={open} xstyle={styles.chevron} />
            {allDone && <Icon icon={IconCheckCircle2} className={stylex.props(styles.doneIcon).className} />}
            <span>{t(allDone ? "guide.done" : "guide.title")}</span>
            <span {...stylex.props(styles.count)}>{t("guide.progress", { done, total: steps.length })}</span>
          </button>
        }
        action={
          <Tooltip content={t("guide.dismiss")}>
            <IconButton title="" icon={IconCrossMedium} size="sm" label={t("guide.dismiss")} disabled={dismiss.isPending} onClick={() => dismiss.mutate()} />
          </Tooltip>
        }
      />
      <Progress value={done} max={steps.length} label={t("guide.title")} valueText={t("guide.progress", { done, total: steps.length })} />
      {!allDone && !open && nextId && (
        <button type="button" {...stylex.props(styles.next, rowHoverMarker)} onClick={go[nextId]}>
          <span {...stylex.props(styles.mark, styles.markNext, styles.nextMark)} aria-hidden="true" />
          <span {...stylex.props(styles.nextText)}>
            <span {...stylex.props(styles.nextTitle)}>{stepLabel(nextId)}</span>
            <span {...stylex.props(styles.nextWhy)}>{t(STEP_WHY[nextId], { name })}</span>
          </span>
          <Icon icon={IconChevronRightMedium} size={12} className={stylex.props(styles.rowChevron, styles.chevronShown, styles.nextChevron).className} />
        </button>
      )}
      <Fold open={open} xstyle={!open && styles.foldClosed} clip={styles.foldInner}>
        {!allDone && (
          <ul {...stylex.props(styles.list)}>
            {steps.map((step) => (
              <li key={step.id}>
                <button
                  type="button"
                  disabled={step.done}
                  {...stylex.props(styles.row, !step.done && rowHoverMarker, step.done && styles.rowDone, step.id === nextId && styles.rowNext)}
                  onClick={go[step.id]}
                >
                  <span {...stylex.props(styles.mark, step.done && styles.markDone, step.id === nextId && styles.markNext)} aria-hidden="true">
                    {step.done && (
                      <span {...stylex.props(styles.tick)}>
                        <Tick />
                      </span>
                    )}
                  </span>
                  <span {...stylex.props(styles.label)}>{stepLabel(step.id)}</span>
                  {!step.done && (
                    <Icon
                      icon={IconChevronRightMedium}
                      size={12}
                      className={stylex.props(styles.rowChevron, step.id === nextId && styles.chevronShown).className}
                    />
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
        {optionalLinks}
      </Fold>
      {pickingProject && mainId && (
        <ProjectFolderDialog
          client={client}
          onClose={() => setPickingProject(false)}
          onChoose={(path) => {
            setPickingProject(false);
            onPage({ kind: "conversation", id: mainId });
            void client.command(mainId, { type: "prompt", message: t("starter.project.prompt", { path }) }).then((result) => {
              if (result.status === "failed" || result.status === "unknown") client.showError(result.error);
            });
          }}
        />
      )}
    </Card>
  );
}
