// Three ways to start, on the composer's shelf in a person's main conversation until they first write there: hand Gooko
// a project folder to set up, start a scheduled task, start a task. Gooko's greeting already asks who they are, so
// there is no card for that. Shown only to someone the server gives a guide (src/setup/onboarding.ts).

import * as stylex from "@stylexjs/stylex";
import { use, useState } from "react";
import { IconChevronRightMedium } from "@/icons/central";
import { choiceHoverMarker } from "@/theme/markers.stylex";
import { colors, layout, motion, radii } from "@/theme/tokens.stylex";
import type { GookoClient } from "../../client.ts";
import { useGookoIdentity } from "../../components/GookoIdentity.tsx";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { NewTaskActionContext } from "../tasks/newTaskContext.ts";
import { ProjectFolderDialog } from "./ProjectFolderDialog.tsx";
import { useOnboarding } from "./useOnboarding.ts";

const styles = stylex.create({
  tray: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
    gap: 4,
    padding: 4,
  },
  card: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: 2,
    minWidth: 0,
    paddingBlock: 8,
    paddingInline: 10,
    borderRadius: radii.md,
    borderWidth: "0.5px",
    borderStyle: "solid",
    borderColor: { default: "transparent", ":hover": colors.line },
    backgroundColor: { default: "transparent", ":hover": colors.composerCard },
    color: colors.text,
    textAlign: "start",
    transform: { default: null, ":active": "scale(0.985)" },
    transitionProperty: "background-color, border-color, transform",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  head: {
    display: "flex",
    alignItems: "center",
    gap: 4,
    width: "100%",
    fontSize: 12.5,
    fontWeight: 550,
    color: colors.strong,
  },
  arrow: {
    marginInlineStart: "auto",
    flexShrink: 0,
    color: { default: colors.faint, [stylex.when.ancestor(":hover", choiceHoverMarker)]: colors.muted },
    transform: { default: "translateX(0)", [stylex.when.ancestor(":hover", choiceHoverMarker)]: "translateX(2px)" },
    transitionProperty: "color, transform",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  desc: {
    fontSize: 11.5,
    lineHeight: 1.4,
    color: colors.muted,
  },
});

interface Props {
  client: GookoClient;
  /** Sends a message to Gooko in this conversation. */
  onPrompt: (text: string) => void;
  /** Puts words at the start of the message being written, for the person to finish. */
  onPrefill: (text: string) => void;
}

export function StarterCards({ client, onPrompt, onPrefill }: Props) {
  const t = useT();
  const { name } = useGookoIdentity();
  const onboarding = useOnboarding(client);
  const newTask = use(NewTaskActionContext);
  const [picking, setPicking] = useState(false);
  if (!onboarding?.eligible || onboarding.wrote) return null;

  const cards = [
    { key: "project", title: t("starter.project.title"), desc: t("starter.project.desc", { name }), onClick: () => setPicking(true) },
    { key: "schedule", title: t("starter.schedule.title"), desc: t("starter.schedule.desc"), onClick: () => onPrefill(t("starter.schedule.prefill")) },
    ...(newTask ? [{ key: "task", title: t("starter.task.title"), desc: t("starter.task.desc", { name }), onClick: () => newTask("") }] : []),
  ];

  return (
    <>
      <div {...stylex.props(styles.tray)}>
        {cards.map((card) => (
          <button key={card.key} type="button" {...stylex.props(styles.card, choiceHoverMarker)} onClick={card.onClick}>
            <span {...stylex.props(styles.head)}>
              {card.title}
              <Icon icon={IconChevronRightMedium} size={12} className={stylex.props(styles.arrow).className} />
            </span>
            <span {...stylex.props(styles.desc)}>{card.desc}</span>
          </button>
        ))}
      </div>
      {picking && (
        <ProjectFolderDialog
          client={client}
          onClose={() => setPicking(false)}
          onChoose={(path) => {
            setPicking(false);
            onPrompt(t("starter.project.prompt", { path }));
          }}
        />
      )}
    </>
  );
}
