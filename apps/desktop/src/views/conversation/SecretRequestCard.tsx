// Docked secure credential prompt card shown above the composer when an agent calls `request_secret`.
// Plaintext values stay strictly in ephemeral component state, submit over pinned TLS via `secrets.submit`,
// never touch `draftStore`, and clear immediately on submit, cancel, or conversation switch.

import * as stylex from "@stylexjs/stylex";
import { type FormEvent, type KeyboardEvent, memo, useEffect, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toaster";
import { IconKey1, IconLock } from "@/icons/central";
import { colors, fontSize, lineHeight, radii, shadows, typography } from "@/theme/tokens.stylex";
import type { GookoClient, PendingSecretRequest, SecretScope } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";

export interface SecretRequestCardProps {
  readonly client: GookoClient;
  readonly conversationId: string;
  readonly request: PendingSecretRequest;
}

export const SecretRequestCard = memo(function SecretRequestCard({ client, conversationId, request }: SecretRequestCardProps) {
  const t = useT();
  const [scope, setScope] = useState<SecretScope>(request.suggestedScope);
  const [value, setValue] = useState("");
  const [overwriteMode, setOverwriteMode] = useState(!request.existsInKeychain);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  // The owner's own tick: also allow the routine the assistant named to use this secret (saved permanently only).
  const [allowRoutine, setAllowRoutine] = useState(false);
  const routine = request.routine;
  const routineBox = (
    <Checkbox
      label={t("secrets.allowRoutine", { name: routine?.name ?? "" })}
      checked={allowRoutine}
      disabled={busy}
      onCheckedChange={(next) => setAllowRoutine(next)}
    />
  );
  // The owner's own tick: every session of this session's project may use it from now on (saved permanently only).
  const [allowProject, setAllowProject] = useState(false);
  const project = request.project;
  const projectBox = (
    <Checkbox
      label={t("secrets.allowProject", { name: project?.title ?? "" })}
      checked={allowProject}
      disabled={busy}
      onCheckedChange={(next) => setAllowProject(next)}
    />
  );
  const inputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!request.id) return;
    setScope(request.suggestedScope);
    setValue("");
    setOverwriteMode(!request.existsInKeychain);
    setBusy(false);
    setError(undefined);
    setAllowRoutine(false);
    setAllowProject(false);
    if (!request.existsInKeychain) {
      // Only autofocus when nothing else (like the composer textarea) holds focus.
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (!active || active === document.body) {
          inputRef.current?.focus();
        }
      });
    }
  }, [request.id, request.existsInKeychain, request.suggestedScope]);

  const enterOverwriteMode = () => {
    setOverwriteMode(true);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const handleAuthorizeExisting = async () => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await client.request("secrets.submit", {
        conversationId: conversationId,
        requestId: request.id,
        name: request.name,
        useExisting: true,
        scope: "permanent",
        ...(request.label !== undefined ? { label: request.label } : {}),
        notifyAgent: true,
        ...(routine && allowRoutine ? { scheduleId: routine.id } : {}),
        ...(project && allowProject ? { projectId: project.id } : {}),
      });
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleSubmitNew = async (event?: FormEvent) => {
    event?.preventDefault();
    if (busy) return;
    if (!value.trim()) {
      setError(t("secrets.valueRequired"));
      inputRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await client.request("secrets.submit", {
        conversationId: conversationId,
        requestId: request.id,
        name: request.name,
        value,
        scope,
        ...(request.label !== undefined ? { label: request.label } : {}),
        notifyAgent: true,
        ...(routine && allowRoutine && scope === "permanent" ? { scheduleId: routine.id } : {}),
        ...(project && allowProject && scope === "permanent" ? { projectId: project.id } : {}),
      });
      if (mountedRef.current) setValue("");
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleCancel = async () => {
    if (busy) return;
    setBusy(true);
    setValue("");
    try {
      await client.cancelSecretRequest(conversationId, request.id, true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    if (busy) return;
    if (value.length > 0) {
      setValue("");
      setError(undefined);
      return;
    }
    void handleCancel();
  };

  return (
    <section {...stylex.props(styles.card)} aria-label={request.label || request.name} onKeyDown={handleKeyDown}>
      <div {...stylex.props(styles.head)}>
        <div {...stylex.props(styles.titleRow)}>
          {request.label ? (
            <>
              <span {...stylex.props(styles.title)}>{request.label}</span>
              <code {...stylex.props(styles.namePill)}>{request.name}</code>
            </>
          ) : (
            <code {...stylex.props(styles.titleCode)}>{request.name}</code>
          )}
          {request.existsInKeychain && <StatusText tone="ok">{t("secrets.inKeychain")}</StatusText>}
          {request.more !== undefined && request.more > 0 && <span {...stylex.props(styles.more)}>{t("secrets.moreWaiting", { count: request.more })}</span>}
        </div>
        {request.reason && <p {...stylex.props(styles.reason)}>{request.reason}</p>}
      </div>

      {request.existsInKeychain && !overwriteMode ? (
        <div {...stylex.props(styles.existingBody)}>
          <p {...stylex.props(styles.safeHint)}>{t("secrets.existingHint")}</p>
          {project && projectBox}
          {routine && routineBox}
          {error && <p {...stylex.props(styles.errorText)}>{error}</p>}
          <div {...stylex.props(styles.actions)}>
            <Button size="sm" variant="primary" loading={busy} icon={<Icon icon={IconKey1} />} onClick={() => void handleAuthorizeExisting()}>
              {t("secrets.authorizeExisting")}
            </Button>
            <Button size="sm" variant="secondary" disabled={busy} onClick={enterOverwriteMode}>
              {t("secrets.enterNewValue")}
            </Button>
            <span {...stylex.props(styles.spacer)} />
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void handleCancel()}>
              {t("common.cancel")}
            </Button>
          </div>
        </div>
      ) : (
        <form {...stylex.props(styles.form)} onSubmit={(e) => void handleSubmitNew(e)}>
          <TextField
            ref={inputRef}
            type="password"
            size="md"
            prefix={<Icon icon={IconLock} />}
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              if (error) setError(undefined);
            }}
            placeholder={t("secrets.valuePlaceholder")}
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            error={error}
          />
          {project && scope === "permanent" && projectBox}
          {routine && scope === "permanent" && routineBox}
          <div {...stylex.props(styles.controlsRow)}>
            <SegmentedControl<SecretScope>
              size="sm"
              variant="tray"
              value={scope}
              onChange={setScope}
              disabled={busy}
              aria-label={t("secrets.scopeLabel")}
              options={[
                { value: "session", label: t("secrets.scopeSession") },
                { value: "hour", label: t("secrets.scopeHour") },
                { value: "permanent", label: t("secrets.scopePermanent") },
              ]}
            />
            <span {...stylex.props(styles.spacer)} />
            {request.existsInKeychain && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setOverwriteMode(false)}>
                {t("secrets.useExistingBack")}
              </Button>
            )}
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void handleCancel()}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" size="sm" variant="primary" loading={busy} disabled={!value.trim()}>
              {t("secrets.submit")}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
});

const styles = stylex.create({
  card: {
    display: "flex",
    flexDirection: "column",
    gap: 10,
    paddingBlock: 12,
    paddingInline: 12,
    borderRadius: radii.lg,
    backgroundColor: colors.composerCard,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.composerBorder,
    boxShadow: shadows.composer,
  },
  head: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    minWidth: 0,
  },
  titleRow: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
  },
  title: {
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    fontWeight: 500,
    color: colors.strong,
  },
  titleCode: {
    fontFamily: typography.mono,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    fontWeight: 500,
    color: colors.strong,
  },
  namePill: {
    fontFamily: typography.mono,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    paddingBlock: 2,
    paddingInline: 6,
    borderRadius: radii.xs,
    backgroundColor: colors.chip,
    color: colors.text,
  },
  more: {
    marginLeft: "auto",
    fontSize: fontSize.small,
    // On the line of the title.
    lineHeight: lineHeight.body,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  reason: {
    margin: 0,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
  existingBody: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
  },
  safeHint: {
    margin: 0,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
  errorText: {
    margin: 0,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.ink,
  },
  form: {
    display: "flex",
    flexDirection: "column",
    gap: 10,
  },
  controlsRow: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
  },
  actions: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
  },
  spacer: {
    flex: 1,
  },
});
