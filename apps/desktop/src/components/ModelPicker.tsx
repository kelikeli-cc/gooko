// The composer's model picker: a quiet pill (brand mark, model name, effort) that opens a popover with the models
// grouped by provider, then the thinking switch and effort. ↑ ↓ move through the models, Enter or a click picks one,
// Tab reaches the thinking controls, Esc or a click outside closes.

import { Popover } from "@base-ui/react/popover";
import * as stylex from "@stylexjs/stylex";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { away, floatingStyles, Glide, Tick } from "@/components/ui/floating";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Switch } from "@/components/ui/Switch";
import { sx } from "@/components/ui/sx";
import { colors, radii } from "@/theme/tokens.stylex";
import { useT } from "../i18n.ts";
import type { ModelEffort, PickerModel } from "../models.ts";

const EFFORT_KEY = {
  minimal: "picker.minimal",
  low: "picker.low",
  medium: "picker.medium",
  high: "picker.high",
  xhigh: "picker.xhigh",
  max: "picker.max",
} as const;

export function ModelPicker({
  models,
  value,
  onChange,
  thinking,
  onThinkingChange,
  effort,
  onEffortChange,
  onOpenChange,
  returnFocus,
  side = "top",
}: {
  models: PickerModel[];
  value: string;
  onChange: (id: string) => void;
  thinking: boolean;
  onThinkingChange: (on: boolean) => void;
  effort: ModelEffort;
  onEffortChange: (effort: ModelEffort) => void;
  onOpenChange?: (open: boolean) => void;
  /** Puts the focus somewhere when it closes (the composer's field); without it the focus goes back to the pill. */
  returnFocus?: () => void;
  side?: "top" | "bottom";
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(value);
  const list = useRef<HTMLDivElement>(null);
  // How it last closed: a click elsewhere or focus moving on leaves the focus where the person put it.
  const closedBy = useRef<string | undefined>(undefined);
  const uid = useId();
  const groups = useMemo(() => {
    const all: { label?: string; models: PickerModel[] }[] = [];
    for (const m of models) {
      const last = all.at(-1);
      if (last && last.label === m.group) last.models.push(m);
      else all.push({ label: m.group, models: [m] });
    }
    return all;
  }, [models]);
  const current = models.find((m) => m.id === value);
  const efforts = current?.efforts ?? ["low", "medium", "high"];
  const canDisable = current?.canDisableThinking ?? true;
  const showEffort = efforts.length > 0 && (thinking || !canDisable);
  const effortTag = efforts.length > 0 && thinking ? t(EFFORT_KEY[effort]) : undefined;

  const setOpenAll = (next: boolean, details?: { reason: string }) => {
    closedBy.current = next ? undefined : details?.reason;
    setOpen(next);
    if (next) setActive(models.some((m) => m.id === value) ? value : (models[0]?.id ?? value));
    onOpenChange?.(next);
  };
  const pick = (id: string) => {
    onChange(id);
    setOpenAll(false);
  };
  const optionId = (id: string) => `${uid}-${id}`;

  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = models.findIndex((m) => m.id === active);
    let next: number | undefined;
    if (e.key === "ArrowDown") next = Math.min(models.length - 1, at + 1);
    else if (e.key === "ArrowUp") next = Math.max(0, at - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = models.length - 1;
    else if ((e.key === "Enter" || e.key === " ") && models[at]) {
      e.preventDefault();
      pick(models[at].id);
      return;
    }
    if (next === undefined) return;
    e.preventDefault();
    const id = models[next]?.id;
    if (id) {
      setActive(id);
      showOption(id);
    }
  };
  const showOption = (id: string) => list.current?.querySelector(`#${CSS.escape(optionId(id))}`)?.scrollIntoView({ block: "nearest" });
  // The current model is in view when the list opens.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only on opening
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => showOption(active));
    return () => cancelAnimationFrame(frame);
  }, [open]);

  return (
    <Popover.Root open={open} onOpenChange={setOpenAll}>
      <Popover.Trigger
        aria-label={
          effortTag ? t("picker.modelAndEffort", { name: current?.name ?? value, effort: effortTag }) : t("picker.modelOf", { name: current?.name ?? value })
        }
        className={(s) => sx(styles.trigger, s.open && styles.triggerOpen)}
      >
        {current?.icon && <span {...stylex.props(styles.triggerIcon)}>{current.icon}</span>}
        <span {...stylex.props(styles.triggerName)}>{current?.name ?? value}</span>
        {effortTag && <span {...stylex.props(styles.triggerTag)}>{effortTag}</span>}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side={side} align="start" sideOffset={6} collisionPadding={8} className={sx(floatingStyles.positioner)}>
          <Popover.Popup
            data-model-picker=""
            aria-label={t("picker.choose")}
            initialFocus={list}
            finalFocus={() => {
              // Pressed or tabbed elsewhere: the focus stays where it went (a function's `true` would pull it back).
              if (closedBy.current === "outside-press" || closedBy.current === "focus-out") return false;
              if (!returnFocus) return true;
              returnFocus();
              return false;
            }}
            className={(s) => sx(floatingStyles.surface, styles.popup, away(s) && floatingStyles.away)}
          >
            <div
              ref={list}
              role="listbox"
              tabIndex={0}
              aria-label={t("picker.choose")}
              aria-activedescendant={optionId(active)}
              onKeyDown={onListKey}
              {...stylex.props(floatingStyles.list, styles.list)}
            >
              <Glide />
              {groups.map(({ label, models: group }, i) => (
                // biome-ignore lint/a11y/useSemanticElements: a group of options in a listbox, no fieldset
                <div key={group[0]!.id} role="group" aria-label={label}>
                  {label && (
                    <div aria-hidden="true" {...stylex.props(styles.group, i > 0 && styles.groupRule)}>
                      {label}
                    </div>
                  )}
                  {group.map((m) => (
                    // biome-ignore lint/a11y/useKeyWithClickEvents: the listbox takes the keys
                    <div
                      key={m.id}
                      id={optionId(m.id)}
                      role="option"
                      tabIndex={-1}
                      aria-selected={m.id === value}
                      data-highlighted={m.id === active ? "" : undefined}
                      {...stylex.props(floatingStyles.item, styles.option)}
                      onClick={() => pick(m.id)}
                      onMouseMove={() => setActive(m.id)}
                    >
                      {m.icon && <span {...stylex.props(floatingStyles.icon)}>{m.icon}</span>}
                      <span {...stylex.props(floatingStyles.label, m.id === value && styles.optionOn)}>{m.name}</span>
                      {m.id === value && <Tick />}
                    </div>
                  ))}
                </div>
              ))}
            </div>
            {efforts.length > 0 && (
              <div {...stylex.props(styles.settings)}>
                {canDisable && (
                  <Switch
                    size="sm"
                    placement="end"
                    label={t("picker.thinking")}
                    checked={thinking}
                    onCheckedChange={onThinkingChange}
                    xstyle={styles.switchRow}
                  />
                )}
                {showEffort && (
                  <div {...stylex.props(styles.effort)}>
                    <span {...stylex.props(styles.effortLabel)}>{t("picker.effort")}</span>
                    <SegmentedControl
                      size="sm"
                      fullWidth
                      aria-label={t("picker.effort")}
                      value={effort}
                      onChange={onEffortChange}
                      options={efforts.map((e) => ({ value: e, label: t(EFFORT_KEY[e]) }))}
                    />
                  </div>
                )}
              </div>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

const styles = stylex.create({
  // As tall as the round attach and send buttons beside it.
  trigger: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    height: 30,
    paddingInlineStart: 6,
    paddingInlineEnd: 8,
    borderWidth: 0,
    borderRadius: radii.pill,
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    color: { default: colors.text, ":hover": colors.ink },
    font: "inherit",
    fontSize: 13,
    fontWeight: 500,
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    transitionProperty: "background-color, color",
    transitionDuration: "120ms",
  },
  triggerOpen: { backgroundColor: colors.hover, color: colors.ink },
  triggerIcon: { display: "grid", flex: "none", placeItems: "center", width: 16, height: 16 },
  triggerName: { minWidth: 0, overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" },
  triggerTag: { flex: "none", fontWeight: 400, color: colors.muted },
  popup: { width: "min(284px, calc(100vw - 32px))", padding: 5, borderRadius: 13 },
  list: { maxHeight: "min(360px, calc(var(--available-height) - 120px))", overflowY: "auto", outline: "none", padding: 0 },
  group: { paddingTop: 4, paddingInline: 8, paddingBottom: 3, fontSize: 11, fontWeight: 500, lineHeight: "14px", color: colors.muted },
  groupRule: { marginTop: 6, paddingTop: 6, borderTopWidth: 0.5, borderTopStyle: "solid", borderTopColor: colors.line },
  option: { minHeight: 34, gap: 9, borderRadius: 8 },
  optionOn: { fontWeight: 500, color: colors.strong },
  settings: {
    display: "grid",
    gap: 4,
    marginTop: 5,
    marginInline: -5,
    paddingTop: 6,
    paddingInline: 5,
    paddingBottom: 1,
    borderTopWidth: 0.5,
    borderTopStyle: "solid",
    borderTopColor: colors.line,
  },
  switchRow: { minHeight: 30, paddingInline: 8, fontSize: 13, color: colors.text },
  effort: { display: "grid", gap: 6, paddingTop: 2, paddingInline: 6, paddingBottom: 5 },
  effortLabel: { paddingInline: 2, fontSize: 12, fontWeight: 500, color: colors.muted },
});
