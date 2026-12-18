// Reusable file-backed script editor card (consolidates Setup, Start, and Archive scripts).

import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { IconExclamationTriangle } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { settingsStyles } from "@/views/settings/settings.styles";
import type { ProjectDetail } from "../../client.ts";
import { CodeEditor } from "../../components/CodeEditor.tsx";
import { shortHome } from "../../format.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { projectSettingsStyles } from "./project-settings.styles.ts";

export interface ProjectScriptCardProps {
  /** What the editor belongs to (project, or project and folder): a new scope resets the draft. */
  scope: string;
  patchKey: "setupScript" | "startScript" | "archiveScript";
  /** Sent with the script (e.g. the folder it belongs to). */
  patchExtra?: Record<string, unknown>;
  script: ProjectDetail["scripts"]["start"];
  /** Accessible name; shown as the card title unless `bare` (the section header already says it). */
  title: string;
  subtitle?: string;
  bare?: boolean;
  idleHint: string;
  placeholder: string;
  minRows?: number;
  /** Shown next to the title while there is no script (e.g. reuse another folder's). */
  emptyAction?: ReactNode;
  patchProject: (patch: Record<string, unknown>, onErr?: (msg: string) => void) => Promise<boolean>;
}

export function ProjectScriptCard({
  scope,
  patchKey,
  patchExtra,
  script,
  title,
  subtitle,
  bare,
  idleHint,
  placeholder,
  minRows,
  emptyAction,
  patchProject,
}: ProjectScriptCardProps) {
  const t = useT();
  const [value, setValue] = useState(script.content);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const prevRef = useRef({ scope, content: script.content });
  const submittedRef = useRef<string | undefined>(undefined);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const prev = prevRef.current;
    const sameProject = prev.scope === scope;
    const sub = submittedRef.current;
    if (!sameProject) {
      submittedRef.current = undefined;
      setError("");
      setValue(script.content);
    } else {
      setValue((cur) => (cur === prev.content || (sub !== undefined && cur === sub) ? script.content : cur));
      if (sub !== undefined && sub === script.content) submittedRef.current = undefined;
    }
    prevRef.current = { scope, content: script.content };
  }, [scope, script.content]);

  const dirty = value !== script.content;

  const save = async () => {
    if (!dirty || saving) return;
    setError("");
    setSaving(true);
    const nextValue = value;
    submittedRef.current = nextValue;
    const ok = await patchProject({ ...patchExtra, [patchKey]: nextValue }, setError);
    if (!ok && submittedRef.current === nextValue) submittedRef.current = undefined;
    if (mountedRef.current) setSaving(false);
  };

  return (
    <section {...stylex.props(settingsStyles.card, projectSettingsStyles.scriptCard)} aria-label={title}>
      {(!bare || script.path || (script.source === "none" && emptyAction)) && (
        <div {...stylex.props(styles.head)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>
              {!bare && title}
              {script.path && (
                <StatusText dot={false} className={stylex.props(sharedStyles.mono).className}>
                  {shortHome(script.path)}
                </StatusText>
              )}
            </b>
            {!bare && subtitle && <small {...stylex.props(settingsStyles.labelDesc)}>{subtitle}</small>}
          </span>
          {script.source === "none" && !dirty && emptyAction}
        </div>
      )}
      {script.sharedWith.length > 0 && (
        <div {...stylex.props(projectSettingsStyles.warnBanner)} role="status">
          <Icon icon={IconExclamationTriangle} size={15} className={stylex.props(projectSettingsStyles.warnBannerIcon).className} />
          <span>{t("project.scriptSharedWarn", { projects: script.sharedWith.join(t("common.listJoin")) })}</span>
        </div>
      )}
      <CodeEditor
        ariaLabel={title}
        value={value}
        onChange={(next) => {
          setValue(next);
          setError("");
        }}
        onSave={() => void save()}
        placeholder={placeholder}
        minRows={minRows}
      />
      <div {...stylex.props(projectSettingsStyles.scriptFoot)}>
        <span {...stylex.props(projectSettingsStyles.footStatus)}>
          {error ? <span {...stylex.props(settingsStyles.errorText)}>{error}</span> : dirty ? t("project.unsavedShortcut") : idleHint}
        </span>
        <span {...stylex.props(settingsStyles.control)}>
          {dirty && (
            <Button
              size="sm"
              variant="secondary"
              disabled={saving}
              onClick={() => {
                setValue(script.content);
                setError("");
              }}
            >
              {t("project.reset")}
            </Button>
          )}
          <Button size="sm" loading={saving} disabled={!dirty} onClick={() => void save()}>
            {t("settings.save")}
          </Button>
        </span>
      </div>
    </section>
  );
}

const styles = stylex.create({
  head: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
  },
});
