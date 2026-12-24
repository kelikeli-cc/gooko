// An integration as a form, with optional OAuth settings: one to change, or to set up by hand (McpAddDialog.tsx adds the rest).

import * as stylex from "@stylexjs/stylex";
import { useEffect, useMemo, useRef, useState } from "react";
import { ScopeToggle } from "@/components/ScopeToggle";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { TextArea } from "@/components/ui/TextArea";
import { TextField } from "@/components/ui/TextField";
import { IconChevronDownMedium } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { colors, layout, radii } from "@/theme/tokens.stylex";
import type { GookoClient, McpExposure, McpRoleScope, McpServerConfig, McpTransport } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { errorText } from "../settings/queries.ts";
import { type McpLayer, McpLayerField } from "./McpLayerField.tsx";
import { McpValueRows } from "./McpValueRows.tsx";
import { mcpStyles } from "./mcp.styles.ts";
import { DEFAULT_SCOPES, type McpFix, mcpAdvancedOpen } from "./presets.ts";
import { kvRecordOf, kvRowsOf, openForFix } from "./values.ts";

export function McpEditorDialog({
  client,
  editing,
  fix,
  onClose,
  onSaved,
}: {
  client: GookoClient;
  editing?: McpServerConfig;
  /** What was wrong with it: the form opens there. */
  fix?: McpFix;
  onClose: () => void;
  onSaved: (enabled: boolean) => void;
}) {
  const t = useT();
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const savedLayer: McpLayer = editing?.layer ?? "personal";
  const [layer, setLayer] = useState<McpLayer>(savedLayer);
  const [name, setName] = useState(editing?.name ?? "");
  const [description, setDescription] = useState(editing?.description ?? "");
  const [transport, setTransport] = useState<McpTransport>(editing?.transport ?? "http");
  const [url, setUrl] = useState(editing?.url ?? "");
  const [command, setCommand] = useState(editing?.command ?? "");
  const [argsText, setArgsText] = useState((editing?.args ?? []).join("\n"));
  const [cwd, setCwd] = useState(editing?.cwd ?? "");
  const [exposure, setExposure] = useState<McpExposure>(editing?.exposure ?? "codemode");
  const [scopes, setScopes] = useState<McpRoleScope>(editing?.scopes ?? DEFAULT_SCOPES);
  const [openedHeaders] = useState(() => openForFix(kvRowsOf(editing?.headers), fix));
  const [openedEnv] = useState(() => openForFix(kvRowsOf(editing?.env), fix));
  const [headerRows, setHeaderRows] = useState(openedHeaders.rows);
  const [envRows, setEnvRows] = useState(openedEnv.rows);
  const kvRows = transport === "http" ? headerRows : envRows;
  const oauth = editing?.oauth;
  const [oauthClientId, setOauthClientId] = useState(oauth?.clientId ?? "");
  // The saved one never comes back to the form: only whether there is one.
  const [oauthSecret, setOauthSecret] = useState("");
  const [oauthCallbackPort, setOauthCallbackPort] = useState(oauth?.callbackPort ? String(oauth.callbackPort) : "");
  const [oauthCallbackUrl, setOauthCallbackUrl] = useState(oauth?.callbackUrl ?? "");
  const [oauthOpen, setOauthOpen] = useState(Boolean(oauth?.clientId || oauth?.clientSecret || oauth?.callbackPort || oauth?.callbackUrl));
  const [advancedOpen, setAdvancedOpen] = useState(() => mcpAdvancedOpen(exposure, scopes));
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  // A sign-in belongs to the name and the URL it was made with (src/mcp/requests.ts).
  const signsOut = editing?.signIn === "in" && (transport !== "http" || name.trim() !== editing.name || url.trim() !== editing.url);

  const exposureOptions = useMemo(
    () => [
      { value: "codemode", label: t("mcp.expCodemode"), description: t("mcp.expCodemodeHint") },
      { value: "deferred", label: t("mcp.expDeferred"), description: t("mcp.expDeferredHint") },
      { value: "direct", label: t("mcp.expDirect"), description: t("mcp.expDirectHint") },
      { value: "hidden", label: t("mcp.expHidden"), description: t("mcp.expHiddenHint") },
    ],
    [t],
  );

  const saveForm = async () => {
    if (saving || !name.trim() || (transport === "http" ? !url.trim() : !command.trim())) return;
    setFormError("");
    const kv = kvRecordOf(kvRows);
    if (!kv) {
      setFormError(t("mcp.kvKeyRequired"));
      return;
    }
    const nextOAuth: Record<string, unknown> = { ...(editing?.oauth ?? {}) };
    if (oauthClientId.trim()) nextOAuth.clientId = oauthClientId.trim();
    else delete nextOAuth.clientId;
    if (oauthSecret.trim()) nextOAuth.clientSecret = oauthSecret.trim();
    const rawPort = oauthCallbackPort.trim();
    if (rawPort) {
      const parsedPort = Number(rawPort);
      if (!/^\d+$/.test(rawPort) || !Number.isInteger(parsedPort) || parsedPort <= 0 || parsedPort > 65535) {
        setFormError(`${t("mcp.oauthCallbackPort")}: 1–65535`);
        return;
      }
      nextOAuth.callbackPort = parsedPort;
    } else {
      delete nextOAuth.callbackPort;
    }
    if (oauthCallbackUrl.trim()) nextOAuth.callbackUrl = oauthCallbackUrl.trim();
    else delete nextOAuth.callbackUrl;

    const enabled = editing?.enabled ?? true;
    const payload: Record<string, unknown> = {
      name: name.trim(),
      layer,
      ...(editing ? { previousName: editing.name, previousLayer: savedLayer } : { create: true }),
      transport,
      enabled,
      exposure,
      description: description.trim(),
      scopes,
      ...(editing?.toolExposure ? { toolExposure: editing.toolExposure } : {}),
      ...(transport === "http" && Object.keys(nextOAuth).length > 0 ? { oauth: nextOAuth } : {}),
    };
    if (transport === "http") {
      payload.url = url.trim();
      if (Object.keys(kv).length) payload.headers = kv;
    } else {
      payload.command = command.trim();
      const args = argsText
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      if (args.length) payload.args = args;
      if (Object.keys(kv).length) payload.env = kv;
      if (cwd.trim()) payload.cwd = cwd.trim();
    }
    setSaving(true);
    try {
      await client.request("save_mcp", payload);
      if (mountedRef.current) onSaved(enabled);
    } catch (reason) {
      if (mountedRef.current) setFormError(errorText(reason));
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  return (
    <Dialog
      open
      closeOnBackdrop={
        !(
          name.trim() ||
          url.trim() ||
          command.trim() ||
          headerRows.length > 0 ||
          envRows.length > 0 ||
          oauthClientId ||
          oauthSecret ||
          oauthCallbackPort ||
          oauthCallbackUrl
        )
      }
      onOpenChange={(open) => !open && !saving && onClose()}
      title={editing ? t("mcp.editTitle") : t("mcp.addTitle")}
      error={formError}
      size="lg"
      closeLabel={t("common.close")}
      footer={
        <>
          <Button variant="secondary" disabled={saving} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            loading={saving}
            disabled={!name.trim() || (transport === "http" ? !url.trim() : !command.trim())}
            onClick={() => void saveForm()}
          >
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
            void saveForm();
          }
        }}
      >
        <McpLayerField client={client} value={layer} saved={savedLayer} onChange={setLayer} />
        <div {...stylex.props(styles.formGrid)}>
          <div {...stylex.props(mcpStyles.formField)}>
            <label {...stylex.props(mcpStyles.fieldLabel)} htmlFor="mcp-name">
              {t("mcp.name")}
            </label>
            <TextField
              id="mcp-name"
              data-autofocus={fix?.field === "address" || fix?.field === "command" ? undefined : ""}
              inputXstyle={sharedStyles.mono}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="linear"
            />
          </div>
          <div {...stylex.props(mcpStyles.formField)}>
            <span {...stylex.props(mcpStyles.fieldLabel)}>{t("mcp.transport")}</span>
            <SegmentedControl<McpTransport>
              variant="tray"
              size="md"
              aria-label={t("mcp.transport")}
              value={transport}
              onChange={setTransport}
              options={[
                { value: "http", label: t("mcp.transportHttp") },
                { value: "stdio", label: t("mcp.transportStdio") },
              ]}
            />
          </div>
        </div>

        <div {...stylex.props(mcpStyles.formField)}>
          <label {...stylex.props(mcpStyles.fieldLabel)} htmlFor="mcp-desc">
            {t("mcp.description")}
          </label>
          <TextField id="mcp-desc" value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t("mcp.descriptionPlaceholder")} />
          <small {...stylex.props(mcpStyles.fieldHint)}>{t("mcp.descriptionHint")}</small>
        </div>

        {transport === "http" ? (
          <div {...stylex.props(mcpStyles.formField)}>
            <label {...stylex.props(mcpStyles.fieldLabel)} htmlFor="mcp-url">
              URL
            </label>
            <TextField
              id="mcp-url"
              data-autofocus={fix?.field === "address" ? "" : undefined}
              inputXstyle={sharedStyles.mono}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://mcp.linear.app/mcp"
            />
          </div>
        ) : (
          <>
            <div {...stylex.props(mcpStyles.formRow)}>
              <div {...stylex.props(mcpStyles.formField, mcpStyles.formFieldGrow)}>
                <label {...stylex.props(mcpStyles.fieldLabel)} htmlFor="mcp-cmd">
                  {t("mcp.command")}
                </label>
                <TextField
                  id="mcp-cmd"
                  data-autofocus={fix?.field === "command" ? "" : undefined}
                  inputXstyle={sharedStyles.mono}
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  placeholder="npx"
                />
              </div>
              <div {...stylex.props(mcpStyles.formField, mcpStyles.formFieldGrow)}>
                <label {...stylex.props(mcpStyles.fieldLabel)} htmlFor="mcp-cwd">
                  {t("mcp.cwd")}
                </label>
                <TextField id="mcp-cwd" inputXstyle={sharedStyles.mono} value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="~/Code" />
              </div>
            </div>
            <div {...stylex.props(mcpStyles.formField)}>
              <label {...stylex.props(mcpStyles.fieldLabel)} htmlFor="mcp-args">
                {t("mcp.args")}
              </label>
              <TextArea
                id="mcp-args"
                inputXstyle={sharedStyles.mono}
                minRows={3}
                maxRows={6}
                value={argsText}
                onChange={(e) => setArgsText(e.target.value)}
                onSubmitShortcut={() => void saveForm()}
                placeholder={"-y\n@modelcontextprotocol/server-filesystem"}
              />
            </div>
          </>
        )}

        {signsOut && <p {...stylex.props(mcpStyles.fieldHint, styles.signsOut)}>{t("mcp.signInAgainHint")}</p>}

        <McpValueRows
          key={transport}
          kind={transport === "http" ? "headers" : "env"}
          rows={kvRows}
          focusRow={transport === "http" ? openedHeaders.focus : openedEnv.focus}
          onChange={transport === "http" ? setHeaderRows : setEnvRows}
        />

        {transport === "http" && !kvRows.some((r) => r.key.trim().toLowerCase() === "authorization") && (
          <div {...stylex.props(styles.oauthWrap)}>
            <button type="button" {...stylex.props(styles.oauthToggle)} aria-expanded={oauthOpen} onClick={() => setOauthOpen((v) => !v)}>
              <span>{t("mcp.oauthAdvanced")}</span>
              <Icon icon={IconChevronDownMedium} size={12} className={stylex.props(styles.oauthChevron, oauthOpen && styles.oauthChevronOpen).className} />
            </button>
            {oauthOpen && (
              <div {...stylex.props(styles.oauthBody)}>
                <div {...stylex.props(styles.oauthGrid)}>
                  <div {...stylex.props(mcpStyles.formField)}>
                    <label {...stylex.props(mcpStyles.fieldLabel)} htmlFor="mcp-oauth-cid">
                      {t("mcp.oauthClientId")}
                    </label>
                    <TextField
                      id="mcp-oauth-cid"
                      size="sm"
                      inputXstyle={sharedStyles.mono}
                      value={oauthClientId}
                      onChange={(e) => setOauthClientId(e.target.value)}
                      placeholder="1234567890.1234567890"
                    />
                  </div>
                  <div {...stylex.props(mcpStyles.formField)}>
                    <label {...stylex.props(mcpStyles.fieldLabel)} htmlFor="mcp-oauth-port">
                      {t("mcp.oauthCallbackPort")}
                    </label>
                    <TextField
                      id="mcp-oauth-port"
                      size="sm"
                      inputXstyle={sharedStyles.mono}
                      value={oauthCallbackPort}
                      onChange={(e) => setOauthCallbackPort(e.target.value)}
                      placeholder="8765"
                    />
                  </div>
                </div>
                <div {...stylex.props(mcpStyles.formField)}>
                  <label {...stylex.props(mcpStyles.fieldLabel)} htmlFor="mcp-oauth-secret">
                    {t("mcp.oauthClientSecret")}
                  </label>
                  <TextField
                    id="mcp-oauth-secret"
                    size="sm"
                    type="password"
                    autoComplete="off"
                    inputXstyle={sharedStyles.mono}
                    value={oauthSecret}
                    onChange={(e) => setOauthSecret(e.target.value)}
                    placeholder={oauth?.clientSecret ? t("mcp.valueReplaceHint") : ""}
                  />
                </div>
                <div {...stylex.props(mcpStyles.formField)}>
                  <label {...stylex.props(mcpStyles.fieldLabel)} htmlFor="mcp-oauth-cb">
                    {t("mcp.oauthCallbackUrl")}
                  </label>
                  <TextField
                    id="mcp-oauth-cb"
                    size="sm"
                    inputXstyle={sharedStyles.mono}
                    value={oauthCallbackUrl}
                    onChange={(e) => setOauthCallbackUrl(e.target.value)}
                    placeholder="http://localhost:8765/callback"
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {/* How it loads and which conversations it reaches: the defaults suit most servers. */}
        <div {...stylex.props(styles.oauthWrap)}>
          <button type="button" {...stylex.props(styles.oauthToggle)} aria-expanded={advancedOpen} onClick={() => setAdvancedOpen((v) => !v)}>
            <span>{t("settings.advanced")}</span>
            <Icon icon={IconChevronDownMedium} size={12} className={stylex.props(styles.oauthChevron, advancedOpen && styles.oauthChevronOpen).className} />
          </button>
          {advancedOpen && (
            <div {...stylex.props(styles.oauthBody)}>
              <div {...stylex.props(styles.formGrid)}>
                <div {...stylex.props(mcpStyles.formField)}>
                  <span {...stylex.props(mcpStyles.fieldLabel)}>{t("mcp.exposure")}</span>
                  <Select aria-label={t("mcp.exposure")} value={exposure} options={exposureOptions} onChange={(v) => setExposure(v as McpExposure)} />
                </div>
                <div {...stylex.props(mcpStyles.formField)}>
                  <span {...stylex.props(mcpStyles.fieldLabel)}>{t("mcp.scopeLabel")}</span>
                  <div {...stylex.props(styles.scopesInline)}>
                    <ScopeToggle scopes={scopes} onChange={setScopes} />
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </form>
    </Dialog>
  );
}

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;

const styles = stylex.create({
  signsOut: {
    margin: 0,
  },
  formGrid: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    rowGap: 12,
    columnGap: 16,
    alignItems: "start",
  },
  scopesInline: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
    minHeight: 32,
  },
  oauthWrap: {
    borderRadius: radii.md,
    backgroundColor: colors.tray,
    boxShadow: `inset 0 0 0 0.5px ${colors.line}`,
    overflow: "hidden",
  },
  oauthToggle: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    width: "100%",
    paddingBlock: 10,
    paddingInline: 12,
    borderWidth: 0,
    borderRadius: {
      default: null,
      ":focus-visible": radii.md,
    },
    backgroundColor: "transparent",
    color: {
      default: colors.muted,
      ":hover": colors.ink,
    },
    fontSize: 12,
    fontWeight: 500,
    textAlign: "left",
    outlineOffset: {
      default: null,
      ":focus-visible": -2,
    },
  },
  oauthChevron: {
    transitionProperty: { default: "rotate", [REDUCED_MOTION]: "none" },
    transitionDuration: "200ms",
    transitionTimingFunction: layout.ease,
  },
  oauthChevronOpen: {
    rotate: "180deg",
  },
  oauthBody: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    paddingTop: 0,
    paddingRight: 12,
    paddingBottom: 12,
    paddingLeft: 12,
  },
  oauthGrid: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) 120px",
    gap: 10,
  },
});
