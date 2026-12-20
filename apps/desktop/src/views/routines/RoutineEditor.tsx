// New / edit routine: when it runs (picked, not cron), what runs (AI or only a script), where its result goes, and the
// advanced bits (scope, model, timeout, secrets, timezone).
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { DropdownMenu } from "@/components/ui/Menu";
import { NumberInput } from "@/components/ui/NumberInput";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { TextArea } from "@/components/ui/TextArea";
import { TextField } from "@/components/ui/TextField";
import { IconChevronDownMedium, IconFolder1, IconKey1, IconRobot2 } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import type { AssistantInfo, GookoClient, ProjectInfo, ScheduleDelivery, ScheduleInfo } from "../../client.ts";
import { useClock } from "../../clock.ts";
import { CodeEditor } from "../../components/CodeEditor.tsx";
import { useGookoIdentity } from "../../components/GookoIdentity.tsx";
import { Icon } from "../../icon.tsx";
import type { ModelChoices } from "../../models.ts";
import {
  type CadenceForm,
  cadenceFields,
  cadenceForm,
  cadenceUsesClock,
  type Frequency,
  parseClock,
  shiftClock,
  timezoneOptions,
  weekdayNames,
} from "../../routineCadence.ts";
import { weekDays } from "../../systemClock.ts";
import { MAX_NOTIFY_LIMIT, notifyLimitParam } from "./notifyLimit.ts";
import { RoutineSecretWarning } from "./RoutineSecretWarning.tsx";
import { routineStyles as styles } from "./routines.styles.ts";
import { useRoutineText } from "./useRoutineText.ts";

/** New routines run on this Mac's clock; the server reads their times in the routine's own zone. */
const DEVICE_TIMEZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
type Mode = "agent" | "script";

/**
 * A time of day typed as text ("930", "9:30", "21.15", "9:30 PM"), settled on blur or Enter; ↑/↓ move it by 5 minutes.
 * `value` is "HH:MM" once settled, shown as this Mac writes it. The native time picker's popup cannot be styled.
 */
function ClockField({
  label,
  value,
  invalid,
  onChange,
  onSettle,
}: {
  label: string;
  value: string;
  invalid: boolean;
  onChange: (value: string) => void;
  onSettle: () => void;
}) {
  const clock = useClock();
  // What is being typed; a settled value shows as this Mac writes it.
  const [draft, setDraft] = useState<string>();
  const text = draft ?? clock.value(value);
  const settle = () => {
    onSettle();
    const next = parseClock(text);
    if (next) {
      onChange(next);
      setDraft(undefined);
    }
  };
  return (
    <TextField
      aria-label={label}
      aria-invalid={invalid || undefined}
      aria-describedby={invalid ? "routine-time-error" : undefined}
      inputMode={clock.hourCycle === "h23" ? "numeric" : "text"}
      value={text}
      placeholder={clock.value("09:00")}
      onChange={(e) => {
        setDraft(e.target.value);
        onChange(e.target.value);
      }}
      onBlur={settle}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) {
          e.preventDefault();
          settle();
        } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          const time = parseClock(text);
          if (time) {
            onChange(shiftClock(time, e.key === "ArrowUp" ? 5 : -5));
            setDraft(undefined);
          }
        }
      }}
    />
  );
}

/** One setting in the card at the top: its name on the left, the control after it. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div {...stylex.props(styles.row)}>
      <span {...stylex.props(styles.rowLabel)}>{label}</span>
      <div {...stylex.props(styles.rowControl)}>{children}</div>
    </div>
  );
}

function Fold({ title, open, onToggle, children }: { title: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <div {...stylex.props(styles.foldWrap)}>
      <button type="button" {...stylex.props(styles.foldToggle)} aria-expanded={open} onClick={onToggle}>
        <span>{title}</span>
        <Icon icon={IconChevronDownMedium} size={14} className={stylex.props(styles.foldChevron, open && styles.foldChevronOpen).className} />
      </button>
      {open && <div {...stylex.props(styles.foldBody)}>{children}</div>}
    </div>
  );
}

export function RoutineEditor({
  client,
  editing,
  projects,
  assistants,
  models,
  onClose,
  onSaved,
}: {
  client: GookoClient;
  editing?: ScheduleInfo;
  projects: readonly ProjectInfo[];
  assistants: readonly AssistantInfo[];
  models: ModelChoices;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const { t, locale, system } = useRoutineText();
  const own = useGookoIdentity();
  const [name, setName] = useState(editing?.name ?? "");
  const [cadence, setCadence] = useState<CadenceForm>(() => cadenceForm(editing));
  const [assistant, setAssistant] = useState(editing?.assistant ?? "");
  const [mode, setMode] = useState<Mode>(editing && !editing.prompt && editing.precheckScript ? "script" : "agent");
  const [prompt, setPrompt] = useState(editing?.prompt ?? "");
  // The script of a routine that only runs a script, and the check an AI routine runs first: two fields, so switching
  // the mode never carries one into the other.
  const [script, setScript] = useState(mode === "script" ? (editing?.precheckScript ?? "") : "");
  const [precheck, setPrecheck] = useState(mode === "agent" ? (editing?.precheckScript ?? "") : "");
  const [delivery, setDelivery] = useState<ScheduleDelivery>(editing?.delivery ?? "conversation");
  const [timeSensitive, setTimeSensitive] = useState(editing?.timeSensitive === true);
  const [project, setProject] = useState(editing?.project ?? "");
  const [model, setModel] = useState(editing?.model ?? "");
  const [thinking, setThinking] = useState(editing?.thinking ?? "");
  const [timeoutMinutes, setTimeoutMinutes] = useState<number | null>(editing?.timeoutMinutes ?? 10);
  // Empty: no limit.
  const [notifyLimit, setNotifyLimit] = useState<number | null>(editing?.notifyLimit ?? null);
  const [secrets, setSecrets] = useState<readonly string[]>(editing?.secrets ?? []);
  const [timezone, setTimezone] = useState(editing?.timezone ?? DEVICE_TIMEZONE);
  // Opened when there is something set in it already.
  const [showAdvanced, setShowAdvanced] = useState(
    Boolean(editing && (editing.precheckScript || editing.project || editing.model || editing.thinking || editing.secrets?.length || editing.notifyLimit)),
  );
  const [keychain, setKeychain] = useState<readonly string[]>();
  const [error, setError] = useState("");
  const [clockChecked, setClockChecked] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    client
      .listSecrets()
      .then((snapshot) => live && setKeychain(snapshot.permanent.map((secret) => secret.name)))
      .catch(() => live && setKeychain([]));
    return () => {
      live = false;
    };
  }, [client]);

  const patch = (next: Partial<CadenceForm>) => setCadence((prev) => ({ ...prev, ...next }));
  const content = mode === "agent" ? prompt.trim() : script.trim();
  const canSave = Boolean(name.trim() && content) && !saving;
  const targetName = (assistant && assistants.find((a) => a.id === assistant)?.name) || own.name;
  const days = useMemo(() => weekdayNames(locale), [locale]);
  // A clock time is read in the routine's timezone; a one-off date (this Mac's time) is not.
  const usesTimezone = !["once", "watch", "manual"].includes(cadence.frequency);
  // Every zone the system knows: worked out once per language and pick, not on each keystroke.
  const zones = useMemo(() => (usesTimezone ? timezoneOptions(locale, DEVICE_TIMEZONE, timezone) : []), [usesTimezone, locale, timezone]);
  // A follow-up speaks only when it has something to tell: that is what ends it.
  const watching = cadence.frequency === "watch";

  const frequencyOptions: { value: Frequency; label: string }[] = [
    { value: "daily", label: t("routines.freqDaily") },
    { value: "weekdays", label: t("routines.freqWeekdays") },
    { value: "weekly", label: t("routines.freqWeekly") },
    { value: "monthly", label: t("routines.freqMonthly") },
    { value: "once", label: t("routines.freqOnce") },
    { value: "watch", label: t("routines.freqWatch") },
    { value: "manual", label: t("routines.freqManual") },
    { value: "custom", label: t("routines.freqCustom") },
  ];
  const deliveryOptions = [
    { value: "conversation", label: t("routines.deliveryConversation"), description: t("routines.deliveryConversationHint", { name: targetName }) },
    ...(mode === "agent" ? [{ value: "findings", label: t("routines.deliveryFindings"), description: t("routines.deliveryFindingsHint") }] : []),
    { value: "record", label: t("routines.deliveryRecord"), description: t("routines.deliveryRecordHint") },
  ];
  const modelOptions = [
    { value: "", label: t("routines.modelDefault") },
    ...models.models.map((m) => ({ value: m.id, label: m.name, icon: m.icon })),
    ...(model && !models.models.some((m) => m.id === model) ? [{ value: model, label: model }] : []),
  ];
  // The levels the model its runs will use takes (this routine's, else its assistant's, else the default).
  const runModelId = model || assistants.find((a) => a.id === assistant)?.model || models.assistantFallback || models.fallback;
  const runModel = models.models.find((m) => m.id === runModelId);
  const levels = runModel ? [...(runModel.canDisableThinking ? ["off"] : []), ...(runModel.efforts ?? [])] : [];
  const levelLabels: Record<string, string> = {
    off: t("settings.thinkingOff"),
    minimal: t("settings.thinkingMinimal"),
    low: t("settings.thinkingLow"),
    medium: t("settings.thinkingMedium"),
    high: t("settings.thinkingHigh"),
    xhigh: t("settings.thinkingXhigh"),
    max: t("settings.thinkingMax"),
  };
  const thinkingOptions = [
    { value: "", label: t("routines.modelDefault") },
    ...levels.map((level) => ({ value: level, label: levelLabels[level] ?? level })),
    ...(thinking && !levels.includes(thinking) ? [{ value: thinking, label: levelLabels[thinking] ?? thinking }] : []),
  ];
  // A model that does not think has nothing to choose (a level set before stays until changed).
  const showThinking = levels.some((level) => level !== "off") || Boolean(thinking);
  const chooseModel = (next: string) => {
    setModel(next);
    // A level the new model does not take goes back to following the assistant.
    const nextModel = models.models.find(
      (m) => m.id === (next || assistants.find((a) => a.id === assistant)?.model || models.assistantFallback || models.fallback),
    );
    if (
      thinking &&
      nextModel &&
      !(thinking === "off" ? nextModel.canDisableThinking : (nextModel.efforts as readonly string[] | undefined)?.includes(thinking))
    ) {
      setThinking("");
    }
  };
  // Named in the saved prompt or script but not ticked here: ticking is the same switch as in the menu below.
  const missingSecrets = (editing?.missingSecrets ?? []).filter((secret) => !secrets.includes(secret));
  const secretsText =
    secrets.length === 0 ? t("routines.secretsNone") : secrets.length <= 2 ? secrets.join(", ") : t("routines.secretsCount", { count: secrets.length });

  const switchMode = (next: Mode) => {
    setMode(next);
    if (next === "script" && delivery === "findings") setDelivery("record");
  };

  const save = async () => {
    if (!canSave) return;
    const fields = cadenceFields(cadence);
    if (!fields) {
      setClockChecked(true);
      return;
    }
    if ((fields.kind === "once" || fields.kind === "watch") && fields.runAt === undefined) {
      setError(t("routines.invalidRunAt"));
      return;
    }
    if (fields.kind === "watch" && fields.untilAt === undefined) {
      setError(t("routines.invalidUntil"));
      return;
    }
    setError("");
    setSaving(true);
    try {
      await client.request("save_schedule", {
        ...(editing ? { id: editing.id } : {}),
        name: name.trim(),
        description: editing?.description ?? "",
        enabled: editing?.enabled ?? true,
        ...fields,
        timezone: timezone.trim() || DEVICE_TIMEZONE,
        project: project || undefined,
        assistant: assistant || undefined,
        prompt: mode === "agent" ? prompt.trim() : "",
        precheckScript: (mode === "agent" ? precheck : script).trim() || undefined,
        model: mode === "agent" ? model || undefined : undefined,
        thinking: mode === "agent" ? thinking : "",
        delivery: watching ? "findings" : delivery,
        // Kept on a routine that records only: nothing of it is sent, so there is nothing loud.
        timeSensitive,
        timeoutMinutes: timeoutMinutes ?? 10,
        notifyLimit: notifyLimitParam(notifyLimit),
        secrets,
      });
      await onSaved();
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  };

  const invalidClock = clockChecked && parseClock(cadence.time) === undefined;
  const zoneNote = timezone.trim() && timezone.trim() !== DEVICE_TIMEZONE ? timezone.trim() : undefined;
  const clock = cadenceUsesClock(cadence.frequency);

  return (
    <Dialog
      error={error}
      open
      closeOnBackdrop={!(name.trim() || content)}
      onOpenChange={(open) => !open && !saving && onClose()}
      title={editing ? t("routines.editTitle") : t("routines.addTitle")}
      size="lg"
      closeLabel={t("common.close")}
      footer={
        <>
          <Button variant="secondary" disabled={saving} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" loading={saving} disabled={!canSave} onClick={() => void save()}>
            {t("settings.save")}
          </Button>
        </>
      }
    >
      <form
        {...stylex.props(sharedStyles.form)}
        onSubmit={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
            e.preventDefault();
            void save();
          }
        }}
      >
        <div {...stylex.props(styles.rows)}>
          <Row label={t("routines.name")}>
            <div {...stylex.props(styles.grow)}>
              <TextField
                aria-label={t("routines.name")}
                data-autofocus=""
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("routines.namePlaceholder")}
              />
            </div>
          </Row>
          <Row label={t("routines.kind")}>
            <div {...stylex.props(styles.fieldFrequency)}>
              <Select
                aria-label={t("routines.kind")}
                value={cadence.frequency}
                options={frequencyOptions}
                onChange={(value) => patch({ frequency: value as Frequency })}
              />
            </div>

            {cadence.frequency === "monthly" && (
              <div {...stylex.props(styles.fieldNarrow)}>
                <NumberInput
                  aria-label={t("routines.monthDay")}
                  unit={t("routines.dayUnit")}
                  min={1}
                  max={31}
                  value={cadence.monthDay}
                  onValueChange={(value) => patch({ monthDay: value ?? 1 })}
                />
              </div>
            )}
            {clock && (
              <div {...stylex.props(styles.fieldTime)}>
                <ClockField
                  label={t("routines.time")}
                  value={cadence.time}
                  invalid={invalidClock}
                  onChange={(next) => patch({ time: next })}
                  onSettle={() => setClockChecked(true)}
                />
              </div>
            )}
            {clock && invalidClock && (
              <small id="routine-time-error" role="alert" {...stylex.props(styles.fieldHint, sharedStyles.noteError)}>
                {t("routines.invalidTime")}
              </small>
            )}
            {(clock || cadence.frequency === "custom") && zoneNote && <small {...stylex.props(styles.fieldHint)}>{zoneNote}</small>}
            {cadence.frequency === "weekly" && (
              <fieldset {...stylex.props(styles.days)} aria-label={t("routines.weekdaysPick")}>
                {weekDays(system.firstDay).map((day) => {
                  const on = cadence.days.includes(day);
                  return (
                    <button
                      key={day}
                      type="button"
                      aria-pressed={on}
                      {...stylex.props(styles.day, on && styles.dayOn)}
                      // At least one day stays picked.
                      onClick={() =>
                        on ? cadence.days.length > 1 && patch({ days: cadence.days.filter((d) => d !== day) }) : patch({ days: [...cadence.days, day] })
                      }
                    >
                      {days[day]}
                    </button>
                  );
                })}
              </fieldset>
            )}
            {(cadence.frequency === "once" || watching) && (
              <div {...stylex.props(styles.fieldWide)}>
                <TextField
                  type="datetime-local"
                  aria-label={watching ? t("routines.watchFrom") : t("routines.runAt")}
                  title={watching ? t("routines.watchFrom") : undefined}
                  inputXstyle={sharedStyles.mono}
                  value={cadence.runAt}
                  onChange={(e) => patch({ runAt: e.target.value })}
                />
              </div>
            )}
            {watching && (
              <div {...stylex.props(styles.fieldTime)}>
                <TextField
                  type="date"
                  aria-label={t("routines.watchUntil")}
                  title={t("routines.watchUntil")}
                  inputXstyle={sharedStyles.mono}
                  value={cadence.until}
                  onChange={(e) => patch({ until: e.target.value })}
                />
              </div>
            )}
            {watching && <small {...stylex.props(styles.fieldHint)}>{t("routines.watchHint")}</small>}
            {cadence.frequency === "custom" && (
              <div {...stylex.props(styles.grow)}>
                <TextField
                  aria-label={t("routines.cronExpr")}
                  title={t("routines.cronExpr")}
                  inputXstyle={sharedStyles.mono}
                  value={cadence.cron}
                  onChange={(e) => patch({ cron: e.target.value })}
                  placeholder="0 9 * * 1-5"
                />
              </div>
            )}
            {cadence.frequency === "manual" && <small {...stylex.props(styles.fieldHint)}>{t("routines.manualHint")}</small>}
          </Row>
          {assistants.length > 0 && (
            <Row label={t("routines.assistant")}>
              <div {...stylex.props(styles.fieldWide)}>
                <Select
                  aria-label={t("routines.assistant")}
                  value={assistant}
                  onChange={setAssistant}
                  options={[
                    { value: "", label: own.name },
                    ...assistants.map((a) => ({ value: a.id, label: a.name, icon: <Icon icon={IconRobot2} size={14} /> })),
                  ]}
                />
              </div>
            </Row>
          )}
          {!watching && (
            <Row label={t("routines.delivery")}>
              <div {...stylex.props(styles.fieldWide)}>
                <Select
                  aria-label={t("routines.delivery")}
                  value={delivery}
                  onChange={(value) => setDelivery(value as ScheduleDelivery)}
                  options={deliveryOptions}
                />
              </div>
            </Row>
          )}
          {(watching || delivery !== "record") && (
            <Row label={t("routines.timeSensitive")}>
              <Switch aria-label={t("routines.timeSensitive")} checked={timeSensitive} onCheckedChange={setTimeSensitive} />
              <small {...stylex.props(styles.fieldHint)}>{t("routines.timeSensitiveHint")}</small>
            </Row>
          )}
        </div>

        <div {...stylex.props(styles.formField)}>
          <div {...stylex.props(styles.labelRow)}>
            <span {...stylex.props(styles.fieldLabel)}>{mode === "agent" ? t("routines.prompt") : t("routines.script")}</span>
            <SegmentedControl<Mode>
              variant="tray"
              size="sm"
              aria-label={t("routines.mode")}
              value={mode}
              onChange={switchMode}
              options={[
                { value: "agent", label: t("routines.modeAgent") },
                { value: "script", label: t("routines.modeScript") },
              ]}
            />
          </div>
          {mode === "agent" ? (
            <TextArea
              aria-label={t("routines.prompt")}
              minRows={6}
              maxRows={16}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onSubmitShortcut={() => void save()}
              placeholder={t("routines.promptPlaceholder")}
            />
          ) : (
            <>
              <CodeEditor
                value={script}
                onChange={setScript}
                onSave={() => void save()}
                placeholder={"#!/bin/bash\n"}
                minRows={6}
                ariaLabel={t("routines.script")}
              />
              <small {...stylex.props(styles.fieldHint)}>{t("routines.scriptOnlyHint")}</small>
            </>
          )}
        </div>

        <Fold title={t("routines.advanced")} open={showAdvanced} onToggle={() => setShowAdvanced((v) => !v)}>
          {mode === "agent" && (
            <Row label={t("routines.precheck")}>
              <div {...stylex.props(styles.formField, styles.grow)}>
                <CodeEditor
                  value={precheck}
                  onChange={setPrecheck}
                  onSave={() => void save()}
                  placeholder={"#!/bin/bash\n"}
                  minRows={3}
                  ariaLabel={t("routines.precheckTitle")}
                />
                <small {...stylex.props(styles.fieldHint)}>{t("routines.precheckHint")}</small>
              </div>
            </Row>
          )}
          <Row label={t("routines.project")}>
            <div {...stylex.props(styles.fieldWide)}>
              <Select
                aria-label={t("routines.project")}
                value={project}
                onChange={setProject}
                options={[
                  { value: "", label: t("routines.projectAll") },
                  ...projects.map((p) => ({ value: p.id, label: p.title, icon: <Icon icon={IconFolder1} size={14} /> })),
                ]}
              />
            </div>
          </Row>
          {mode === "agent" && (
            <Row label={t("routines.model")}>
              <div {...stylex.props(styles.fieldWide)}>
                <Select aria-label={t("routines.model")} value={model} onChange={chooseModel} options={modelOptions} />
              </div>
            </Row>
          )}
          {mode === "agent" && showThinking && (
            <Row label={t("picker.effort")}>
              <div {...stylex.props(styles.fieldNarrow)}>
                <Select aria-label={t("picker.effort")} value={thinking} onChange={setThinking} options={thinkingOptions} />
              </div>
            </Row>
          )}
          <Row label={t("routines.timeout")}>
            <div {...stylex.props(styles.fieldNarrow)}>
              <NumberInput
                aria-label={t("routines.timeout")}
                unit={t("routines.minutesUnit")}
                min={1}
                max={30}
                value={timeoutMinutes}
                onValueChange={setTimeoutMinutes}
              />
            </div>
          </Row>
          {(watching || delivery !== "record") && (
            <Row label={t("routines.notifyLimit")}>
              <div {...stylex.props(styles.fieldNarrow)}>
                <NumberInput aria-label={t("routines.notifyLimit")} min={1} max={MAX_NOTIFY_LIMIT} value={notifyLimit} onValueChange={setNotifyLimit} />
              </div>
              <small {...stylex.props(styles.fieldHint)}>{t("routines.notifyLimitHint")}</small>
            </Row>
          )}
          <Row label={t("routines.secrets")}>
            <DropdownMenu
              aria-label={t("routines.secrets")}
              align="start"
              items={(keychain ?? []).map((secret) => ({
                label: secret,
                type: "checkbox" as const,
                checked: secrets.includes(secret),
                keepOpen: true,
                onSelect: () => setSecrets((prev) => (prev.includes(secret) ? prev.filter((s) => s !== secret) : [...prev, secret])),
              }))}
              empty={t("routines.secretsEmpty")}
              trigger={({ triggerProps }) => (
                <Button size="lg" variant="secondary" icon={<Icon icon={IconKey1} size={14} />} title={t("routines.secretsHint")} {...triggerProps}>
                  {secretsText}
                </Button>
              )}
            />
          </Row>
          {usesTimezone && (
            <Row label={t("routines.timezone")}>
              <div {...stylex.props(styles.fieldWide)}>
                <Select aria-label={t("routines.timezone")} value={timezone} onChange={setTimezone} options={zones} />
              </div>
            </Row>
          )}
        </Fold>

        {editing && missingSecrets.length > 0 && (
          <RoutineSecretWarning
            client={client}
            routine={editing.id}
            secrets={missingSecrets}
            onAllow={() => setSecrets((prev) => [...new Set([...prev, ...missingSecrets])])}
          />
        )}
      </form>
    </Dialog>
  );
}
