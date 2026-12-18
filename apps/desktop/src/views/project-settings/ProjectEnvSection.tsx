// Row-based environment variables editor and collapsible built-in $GOOKO_* reference for ProjectSettingsView.

import * as stylex from "@stylexjs/stylex";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { TextField } from "@/components/ui/TextField";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconChevronDownMedium, IconCrossMedium, IconPlusLarge } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { colors, layout, typography } from "@/theme/tokens.stylex";
import { SettingsSectionHeader } from "@/views/settings/SettingsHeader";
import { settingsStyles } from "@/views/settings/settings.styles";
import type { ProjectDetail } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { projectSettingsStyles } from "./project-settings.styles.ts";

interface EnvRow {
  id: number;
  key: string;
  value: string;
}

const VALID_ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

const normalizeEnvRows = (rows: readonly EnvRow[]) => rows.filter((r) => r.key.trim() || r.value.trim()).map((r) => [r.key.trim(), r.value] as const);

const sameEnvEntries = (a: readonly (readonly [string, string])[], b: readonly (readonly [string, string])[]) =>
  a.length === b.length && a.every(([k, v], i) => k === b[i]?.[0] && v === b[i]?.[1]);

export interface ProjectEnvSectionProps {
  detail: ProjectDetail;
  patchProject: (patch: Record<string, unknown>, onErr?: (msg: string) => void) => Promise<boolean>;
}

export function ProjectEnvSection({ detail, patchProject }: ProjectEnvSectionProps) {
  const t = useT();
  const nextRowId = useRef(1);
  const [envRows, setEnvRows] = useState<EnvRow[]>(() => Object.entries(detail.env).map(([key, value]) => ({ id: nextRowId.current++, key, value })));
  const [envError, setEnvError] = useState("");
  const [savingEnv, setSavingEnv] = useState(false);
  const [showAvailableEnv, setShowAvailableEnv] = useState(false);

  const prevRef = useRef({ id: detail.id, env: detail.env });
  const submittedEnvRef = useRef<Record<string, string> | undefined>(undefined);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Preserve newly added untouched blank rows on unrelated saves; only sync on env save if user did not edit further.
  useEffect(() => {
    const prev = prevRef.current;
    const sameProject = prev.id === detail.id;
    const nextEntries = Object.entries(detail.env);
    const sub = submittedEnvRef.current;

    if (!sameProject) {
      submittedEnvRef.current = undefined;
      setEnvError("");
      setEnvRows(nextEntries.map(([key, value]) => ({ id: nextRowId.current++, key, value })));
    } else {
      setEnvRows((cur) => {
        const prevEntries = Object.entries(prev.env);
        const clean = cur.length === prevEntries.length && sameEnvEntries(normalizeEnvRows(cur), prevEntries);
        const matchesSubmitted = Boolean(sub && sameEnvEntries(normalizeEnvRows(cur), Object.entries(sub)));
        if (!clean && !matchesSubmitted) return cur;
        if (cur.length === nextEntries.length && sameEnvEntries(normalizeEnvRows(cur), nextEntries)) return cur;
        return nextEntries.map(([key, value]) => ({ id: nextRowId.current++, key, value }));
      });
      if (sub && sameEnvEntries(Object.entries(sub), nextEntries)) {
        submittedEnvRef.current = undefined;
      }
    }
    prevRef.current = { id: detail.id, env: detail.env };
  }, [detail.id, detail.env]);

  const envDirty = useMemo(() => {
    const saved = Object.entries(detail.env);
    const current = envRows.filter((r) => r.key.trim() || r.value.trim());
    if (saved.length !== current.length) return true;
    return current.some((row, i) => row.key.trim() !== saved[i]?.[0] || row.value !== saved[i]?.[1]);
  }, [detail.env, envRows]);

  const saveEnv = async () => {
    if (!envDirty || savingEnv) return;
    setEnvError("");
    const env: Record<string, string> = {};
    for (const row of envRows) {
      const k = row.key.trim();
      if (!k && !row.value.trim()) continue;
      if (!VALID_ENV_KEY.test(k)) {
        setEnvError(t("project.envKeyInvalid", { key: k || "(empty)" }));
        return;
      }
      if (Object.hasOwn(env, k)) {
        setEnvError(t("project.envDuplicate", { key: k }));
        return;
      }
      env[k] = row.value;
    }
    setSavingEnv(true);
    submittedEnvRef.current = env;
    const ok = await patchProject({ env }, setEnvError);
    if (!ok && submittedEnvRef.current === env) submittedEnvRef.current = undefined;
    if (mountedRef.current) setSavingEnv(false);
  };

  return (
    <>
      <SettingsSectionHeader
        title={t("project.env")}
        description={t("project.envSub")}
        action={
          <Button
            size="sm"
            variant="secondary"
            icon={<Icon icon={IconPlusLarge} size={14} />}
            onClick={() => {
              setEnvRows((rows) => [...rows, { id: nextRowId.current++, key: "", value: "" }]);
              setEnvError("");
            }}
          >
            {t("project.envAdd")}
          </Button>
        }
      />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("project.env")}>
        {envRows.length === 0 ? (
          <div {...stylex.props(settingsStyles.row)}>
            <span {...stylex.props(settingsStyles.mutedVal)}>{t("project.envEmpty")}</span>
          </div>
        ) : (
          envRows.map((row, idx) => (
            <div key={row.id} {...stylex.props(settingsStyles.row, idx > 0 && settingsStyles.rowDivider, styles.envRow)}>
              <TextField
                xstyle={styles.envKey}
                inputXstyle={sharedStyles.mono}
                aria-label={t("project.envKeyLabel")}
                placeholder="NODE_OPTIONS"
                value={row.key}
                spellCheck={false}
                onChange={(e) => {
                  const v = e.target.value;
                  setEnvRows((rows) => rows.map((r, i) => (i === idx ? { ...r, key: v } : r)));
                  setEnvError("");
                }}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") void saveEnv();
                }}
              />
              <span {...stylex.props(styles.envEq)} aria-hidden="true">
                =
              </span>
              <TextField
                xstyle={styles.envVal}
                inputXstyle={sharedStyles.mono}
                aria-label={t("project.envValueLabel")}
                placeholder="--max-old-space-size=8192"
                value={row.value}
                spellCheck={false}
                onChange={(e) => {
                  const v = e.target.value;
                  setEnvRows((rows) => rows.map((r, i) => (i === idx ? { ...r, value: v } : r)));
                  setEnvError("");
                }}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") void saveEnv();
                }}
              />
              <Tooltip content={t("project.envRemoveRow")}>
                <IconButton
                  icon={IconCrossMedium}
                  size="sm"
                  label={t("project.envRemoveRow")}
                  title=""
                  onClick={() => {
                    setEnvRows((rows) => rows.filter((_, i) => i !== idx));
                    setEnvError("");
                  }}
                />
              </Tooltip>
            </div>
          ))
        )}
        {(envDirty || envError) && (
          <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider, styles.cardFoot)}>
            <span {...stylex.props(projectSettingsStyles.footStatus)}>
              {envError ? <span {...stylex.props(settingsStyles.errorText)}>{envError}</span> : t("settings.contextUnsaved")}
            </span>
            <span {...stylex.props(settingsStyles.control)}>
              <Button
                size="sm"
                variant="secondary"
                disabled={savingEnv}
                onClick={() => {
                  setEnvRows(Object.entries(detail.env).map(([key, value]) => ({ id: nextRowId.current++, key, value })));
                  setEnvError("");
                }}
              >
                {t("project.reset")}
              </Button>
              <Button size="sm" loading={savingEnv} disabled={!envDirty} onClick={() => void saveEnv()}>
                {t("settings.save")}
              </Button>
            </span>
          </div>
        )}
        <div {...stylex.props(styles.collapse)}>
          <button type="button" {...stylex.props(styles.collapseHead)} aria-expanded={showAvailableEnv} onClick={() => setShowAvailableEnv((open) => !open)}>
            <span>{t("project.availableEnvTitle")}</span>
            <Icon
              icon={IconChevronDownMedium}
              size={14}
              className={stylex.props(styles.collapseChevron, showAvailableEnv && styles.collapseChevronOpen).className}
            />
          </button>
          {showAvailableEnv && (
            <div {...stylex.props(styles.collapseBody)}>
              <dl {...stylex.props(styles.envRef)}>
                <dt {...stylex.props(sharedStyles.mono, styles.envRefTerm)}>$GOOKO_MAIN_CHECKOUT</dt>
                <dd {...stylex.props(styles.envRefDesc)}>{t("project.envVarMainCheckout")}</dd>
                <dt {...stylex.props(sharedStyles.mono, styles.envRefTerm)}>$GOOKO_WORKTREE</dt>
                <dd {...stylex.props(styles.envRefDesc)}>{t("project.envVarWorktree")}</dd>
                <dt {...stylex.props(sharedStyles.mono, styles.envRefTerm)}>$GOOKO_DIR_&lt;NAME&gt;</dt>
                <dd {...stylex.props(styles.envRefDesc)}>{t("project.envVarDir")}</dd>
                <dt {...stylex.props(sharedStyles.mono, styles.envRefTerm)}>$GOOKO_SESSION_DIR</dt>
                <dd {...stylex.props(styles.envRefDesc)}>{t("project.envVarSessionDir")}</dd>
                <dt {...stylex.props(sharedStyles.mono, styles.envRefTerm)}>$GOOKO_PORT</dt>
                <dd {...stylex.props(styles.envRefDesc)}>{t("project.envVarPort")}</dd>
                <dt {...stylex.props(sharedStyles.mono, styles.envRefTerm)}>$GOOKO_EVIDENCE_DIR</dt>
                <dd {...stylex.props(styles.envRefDesc)}>{t("project.envVarEvidence")}</dd>
                <dt {...stylex.props(sharedStyles.mono, styles.envRefTerm)}>$GOOKO_CONVERSATION</dt>
                <dd {...stylex.props(styles.envRefDesc)}>{t("project.envVarConversation")}</dd>
                <dt {...stylex.props(sharedStyles.mono, styles.envRefTerm)}>$GOOKO_KIND</dt>
                <dd {...stylex.props(styles.envRefDesc)}>{t("project.envVarKind")}</dd>
                <dt {...stylex.props(sharedStyles.mono, styles.envRefTerm)}>PATH / HTTP_PROXY</dt>
                <dd {...stylex.props(styles.envRefDesc)}>{t("project.envVarRuntime")}</dd>
              </dl>
            </div>
          )}
        </div>
      </section>
    </>
  );
}

const MOBILE = "@media (max-width: 900px)" as const;
const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;

const styles = stylex.create({
  envRow: {
    flexDirection: { default: "row", [MOBILE]: "row" },
    alignItems: { default: "center", [MOBILE]: "center" },
    gap: 8,
    minHeight: 52,
  },
  envKey: {
    flex: { default: "0 0 210px", [MOBILE]: "0 1 160px" },
    minWidth: 0,
  },
  envEq: {
    flexShrink: 0,
    color: colors.faint,
    fontFamily: typography.mono,
    fontSize: 12,
  },
  envVal: {
    flex: 1,
    minWidth: 0,
  },
  cardFoot: {
    minHeight: 48,
    paddingTop: 10,
    paddingRight: 14,
    paddingBottom: 10,
    paddingLeft: 16,
  },
  collapse: {
    boxShadow: `inset 0 0.5px 0 ${colors.line}`,
  },
  collapseHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    width: "100%",
    paddingBlock: 10,
    paddingInline: 16,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: {
      default: colors.muted,
      ":hover": colors.ink,
    },
    fontSize: 12,
    fontWeight: 500,
    textAlign: "left",
  },
  collapseChevron: {
    transitionProperty: { default: "rotate", [REDUCED_MOTION]: "none" },
    transitionDuration: "200ms",
    transitionTimingFunction: layout.ease,
  },
  collapseChevronOpen: {
    rotate: "180deg",
  },
  collapseBody: {
    paddingTop: 2,
    paddingInline: 16,
    paddingBottom: 14,
  },
  envRef: {
    margin: 0,
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    rowGap: 6,
    columnGap: 16,
    fontSize: 12,
    lineHeight: "18px",
  },
  envRefTerm: {
    color: colors.strong,
  },
  envRefDesc: {
    margin: 0,
    color: colors.muted,
  },
});
