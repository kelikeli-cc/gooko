// The headers or environment variables of an integration's form, one row each. A value that is saved as a secret, or
// that a command fills in, is said in words and never shown; a new one is typed as a password is.
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { TextField } from "@/components/ui/TextField";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconCrossMedium, IconPlusLarge } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { colors, radii } from "@/theme/tokens.stylex";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { mcpStyles } from "./mcp.styles.ts";
import { type KvRow, newKvRow, type SavedValue, savedValue } from "./values.ts";

export function McpValueRows({
  kind,
  rows,
  focusRow,
  onChange,
}: {
  kind: "headers" | "env";
  rows: readonly KvRow[];
  /** The row whose value takes the focus as the form opens. */
  focusRow?: number;
  onChange: (update: (rows: readonly KvRow[]) => readonly KvRow[]) => void;
}) {
  const t = useT();
  const [focused, setFocused] = useState(focusRow);
  const change = (id: number, next: Partial<KvRow>) => onChange((prev) => prev.map((row) => (row.id === id ? { ...row, ...next } : row)));
  const said = (saved: SavedValue): string =>
    saved.kind === "secret"
      ? t("mcp.valueFromSecret", { name: saved.name })
      : t(saved.kind === "kept" ? "mcp.valueKept" : saved.kind === "gh" ? "mcp.valueFromGh" : "mcp.valueFromCommand");
  return (
    <div {...stylex.props(mcpStyles.formField, styles.section)}>
      <div {...stylex.props(styles.head)}>
        <span {...stylex.props(mcpStyles.fieldLabel)}>{t(kind === "headers" ? "mcp.headers" : "mcp.env")}</span>
        <Button size="sm" variant="secondary" icon={<Icon icon={IconPlusLarge} size={13} />} onClick={() => onChange((prev) => [...prev, newKvRow()])}>
          {t("mcp.addKv")}
        </Button>
      </div>
      {rows.map((row) => {
        const saved = row.replacing || row.saved === undefined ? undefined : savedValue(row.saved);
        // The person's own command is theirs to edit; anything else gets a new value.
        const command = saved?.kind === "command";
        return (
          <div key={row.id} {...stylex.props(mcpStyles.kvRow)}>
            <TextField
              xstyle={styles.name}
              inputXstyle={sharedStyles.mono}
              aria-label={t("mcp.name")}
              placeholder={kind === "headers" ? "Authorization" : "API_KEY"}
              spellCheck={false}
              value={row.key}
              onChange={(e) => change(row.id, { key: e.target.value })}
            />
            {saved ? (
              <span {...stylex.props(styles.saved)}>
                <span {...stylex.props(styles.savedText)}>{said(saved)}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    change(row.id, { replacing: true, ...(command ? { value: row.saved, plain: true } : {}) });
                    setFocused(row.id);
                  }}
                >
                  {t(command ? "common.edit" : "mcp.valueReplace")}
                </Button>
              </span>
            ) : (
              <TextField
                xstyle={mcpStyles.kvVal}
                inputXstyle={sharedStyles.mono}
                type={row.plain ? "text" : "password"}
                autoComplete="off"
                spellCheck={false}
                aria-label={row.key || t("mcp.value")}
                placeholder={row.saved !== undefined ? t("mcp.valueReplaceHint") : kind === "headers" ? "Bearer $" + "{TOKEN}" : "$" + "{MY_TOKEN}"}
                value={row.value}
                autoFocus={focused === row.id}
                onChange={(e) => change(row.id, { value: e.target.value })}
              />
            )}
            <Tooltip content={t("project.envRemoveRow")}>
              <IconButton
                icon={IconCrossMedium}
                size="sm"
                label={t("project.envRemoveRow")}
                title=""
                onClick={() => onChange((prev) => prev.filter((r) => r.id !== row.id))}
              />
            </Tooltip>
          </div>
        );
      })}
    </div>
  );
}

const styles = stylex.create({
  section: {
    paddingTop: 12,
    borderTopWidth: 0.5,
    borderTopStyle: "solid",
    borderTopColor: colors.line,
    gap: 8,
  },
  head: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  name: {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: 180,
    minWidth: 0,
  },
  saved: {
    display: "flex",
    flex: 1,
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minWidth: 0,
    minHeight: 32,
    paddingInline: 10,
    borderRadius: radii.sm,
    backgroundColor: colors.tray,
  },
  savedText: {
    overflow: "hidden",
    fontSize: 12.5,
    color: colors.muted,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});
