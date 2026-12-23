// What waits to be started, on the task page: what the person asked to note, or work a scheduled task or an assistant
// noticed, with why. The row opens its card; starting it and turning it down are beside it, shown under the pointer and
// reachable by Tab.
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { IconButton } from "@/components/ui/IconButton";
import { DropdownMenu, type MenuItem } from "@/components/ui/Menu";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconDotGrid1x3Horizontal, IconPlay } from "@/icons/central";
import { colors } from "@/theme/tokens.stylex";
import type { SuggestionInfo } from "../../../../../src/protocol.ts";
import { useT } from "../../i18n.ts";
import { rowStyles } from "./taskRow.styles.ts";

export function SuggestionRow({
  suggestion,
  who,
  menu,
  onOpen,
  busy,
  onStart,
}: {
  suggestion: SuggestionInfo;
  /** Its project, or the assistant whose list it would go on when that is not the person's own Gooko. */
  who?: string;
  menu: MenuItem[];
  onOpen: () => void;
  busy?: boolean;
  onStart: () => void;
}) {
  const t = useT();
  // Its menu is drawn outside the row: while it is open the row keeps its buttons and its highlight.
  const [menuOpen, setMenuOpen] = useState(false);
  // One line: why now, or failing that what was seen. The whole of both is in its card.
  const second = suggestion.why || suggestion.noticed;
  return (
    <li {...stylex.props(stylex.defaultMarker(), rowStyles.row)}>
      <button type="button" data-inbox-row="" onClick={onOpen} {...stylex.props(rowStyles.main, menuOpen && rowStyles.mainOn)}>
        <span aria-hidden="true" {...stylex.props(rowStyles.markBox)}>
          <span {...stylex.props(styles.mark)} />
        </span>
        <span {...stylex.props(rowStyles.text)}>
          <span dir="auto" {...stylex.props(rowStyles.title)}>
            {suggestion.title}
          </span>
          {second && (
            <span dir="auto" {...stylex.props(rowStyles.second)}>
              {second}
            </span>
          )}
        </span>
        <span {...stylex.props(rowStyles.meta, menuOpen && rowStyles.metaAway)}>{who}</span>
      </button>
      <span {...stylex.props(rowStyles.actions, menuOpen && rowStyles.actionsOn)}>
        <Tooltip content={t("tasks.suggestion.start")} side="top">
          <IconButton icon={IconPlay} size="sm" label={t("tasks.suggestion.start")} title="" disabled={busy} onClick={onStart} />
        </Tooltip>
        <DropdownMenu
          aria-label={t("tasks.menu", { title: suggestion.title })}
          align="end"
          onOpenChange={setMenuOpen}
          items={menu}
          trigger={({ open, triggerProps }) => (
            <IconButton
              {...triggerProps}
              icon={IconDotGrid1x3Horizontal}
              size="sm"
              label={t("tasks.menu", { title: suggestion.title })}
              title=""
              pressed={open}
            />
          )}
        />
      </span>
    </li>
  );
}

const styles = stylex.create({
  // A dashed ring: not a task yet.
  mark: { boxSizing: "border-box", width: 7, height: 7, borderWidth: 1.5, borderStyle: "dashed", borderColor: colors.hint, borderRadius: "50%" },
});
