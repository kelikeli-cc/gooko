// Add / Edit MCP server dialog: paste mcpServers JSON, or fill in the form (from a preset, with optional OAuth settings).

import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { IconButton } from "@/components/ui/IconButton";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { TextArea } from "@/components/ui/TextArea";
import { TextField } from "@/components/ui/TextField";
import { ToggleGroup } from "@/components/ui/ToggleGroup";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconChevronDownMedium, IconCrossMedium, IconPlusLarge } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { colors, layout, radii } from "@/theme/tokens.stylex";
import type { GookoClient, McpExposure, McpImportPreview, McpRoleScope, McpServerConfig, McpTransport } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { useHasOtherPeople } from "../settings/useHasOtherPeople.ts";
import { hasMalformedMcpImportJson } from "./import-syntax.ts";
import { mcpStyles } from "./mcp.styles.ts";
import { DEFAULT_SCOPES, type KvRow, mcpAdvancedOpen, type RemotePreset } from "./presets.ts";

export function McpEditorDialog({
  client,
  editing,
  preset,
  onClose,
  onSaved,
  onImported,
}: {
  client: GookoClient;
  editing?: McpServerConfig;
  /** A popular service picked on the page: the form opens filled in with it. */
  preset?: RemotePreset;
  onClose: () => void;
  onSaved: (enabled: boolean) => void;
  onImported: (count: number) => void;
}) {
  const t = useT();
  const nextKvId = useRef(1);
  const mountedRef = useRef(true);
  const parseSeqRef = useRef(0);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [addMode, setAddMode] = useState<"paste" | "form">(editing || preset ? "form" : "paste");
  // The owner adds to their own servers or to the shared ones; an edit stays in its layer. Alone on the host, there is
  // no one to share with: a new server is their own and the choice is not offered.
  const owner = client.selfInfo?.user.role !== "member";
  const hasOthers = useHasOtherPeople(client);
  const [layer, setLayer] = useState<"personal" | "shared">(editing?.layer ?? "personal");
  const [pasteText, setPasteText] = useState("");
  const [parsedList, setParsedList] = useState<McpImportPreview[]>([]);
  const [parseError, setParseError] = useState("");
  const [parsing, setParsing] = useState(false);

  const [name, setName] = useState(editing?.name ?? preset?.name ?? "");
  // A preset's summary in the person's language: the model reads it either way.
  const [description, setDescription] = useState(editing?.description ?? (preset ? t(`mcp.preset.${preset.name}`) : ""));
  const [transport, setTransport] = useState<McpTransport>(editing?.transport ?? "http");
  const [url, setUrl] = useState(editing?.url ?? preset?.url ?? "");
  const [command, setCommand] = useState(editing?.command ?? "");
  const [argsText, setArgsText] = useState((editing?.args ?? []).join("\n"));
  const [cwd, setCwd] = useState(editing?.cwd ?? "");
  const [exposure, setExposure] = useState<McpExposure>(editing?.exposure ?? "codemode");
  const [scopes, setScopes] = useState<McpRoleScope>(editing?.scopes ?? DEFAULT_SCOPES);
  const [headerRows, setHeaderRows] = useState<KvRow[]>(() =>
    Object.entries(editing?.headers ?? preset?.headers ?? {}).map(([key, value]) => ({ id: nextKvId.current++, key, value })),
  );
  const [envRows, setEnvRows] = useState<KvRow[]>(() => Object.entries(editing?.env ?? {}).map(([key, value]) => ({ id: nextKvId.current++, key, value })));
  const kvRows = transport === "http" ? headerRows : envRows;
  const setKvRows = transport === "http" ? setHeaderRows : setEnvRows;
  const oauth = editing?.oauth;
  const [oauthClientId, setOauthClientId] = useState(oauth?.clientId ?? "");
  const [oauthCallbackPort, setOauthCallbackPort] = useState(oauth?.callbackPort ? String(oauth.callbackPort) : "");
  const [oauthCallbackUrl, setOauthCallbackUrl] = useState(oauth?.callbackUrl ?? "");
  const [oauthOpen, setOauthOpen] = useState(Boolean(oauth?.clientId || oauth?.callbackPort || oauth?.callbackUrl));
  const [advancedOpen, setAdvancedOpen] = useState(() => mcpAdvancedOpen(exposure, scopes));
  const [formError, setFormError] = useState("");
  // Values a command fills in, as they came in: shown as a sentence until Edit (one typed by hand stays a field).
  const [summarized, setSummarized] = useState<ReadonlySet<number>>(
    () => new Set([...headerRows, ...envRows].filter((row) => row.value.startsWith("!")).map((row) => row.id)),
  );
  const [editedRow, setEditedRow] = useState<number>();
  const [saving, setSaving] = useState(false);

  const exposureOptions = useMemo(
    () => [
      { value: "codemode", label: t("mcp.expCodemode"), description: t("mcp.expCodemodeHint") },
      { value: "deferred", label: t("mcp.expDeferred"), description: t("mcp.expDeferredHint") },
      { value: "direct", label: t("mcp.expDirect"), description: t("mcp.expDirectHint") },
      { value: "hidden", label: t("mcp.expHidden"), description: t("mcp.expHiddenHint") },
    ],
    [t],
  );

  const parsePaste = useCallback(
    async (text: string) => {
      const seq = ++parseSeqRef.current;
      if (!text.trim()) {
        setParsedList([]);
        setParseError("");
        return;
      }
      if (hasMalformedMcpImportJson(text)) {
        setParsedList([]);
        setParseError(t("mcp.invalidImportJson"));
        setParsing(false);
        return;
      }
      setParsing(true);
      setParseError("");
      try {
        const res = await client.request<{ servers: McpImportPreview[] }>("parse_mcp_import", { text });
        if (!mountedRef.current || seq !== parseSeqRef.current) return;
        setParsedList(res.servers);
      } catch (reason) {
        if (!mountedRef.current || seq !== parseSeqRef.current) return;
        setParsedList([]);
        setParseError(reason instanceof Error ? reason.message : String(reason));
      } finally {
        if (mountedRef.current && seq === parseSeqRef.current) setParsing(false);
      }
    },
    [client, t],
  );

  useEffect(() => {
    if (editing || addMode !== "paste") return;
    if (!pasteText.trim()) {
      parseSeqRef.current += 1;
      setParsing(false);
      setParsedList([]);
      setParseError("");
      return;
    }
    const timer = setTimeout(() => {
      void parsePaste(pasteText);
    }, 350);
    return () => clearTimeout(timer);
  }, [editing, addMode, pasteText, parsePaste]);

  const importParsed = async () => {
    if (parsedList.length === 0 || saving) return;
    setSaving(true);
    setParseError("");
    try {
      // The server parses the text again and seals its credentials: the preview carries none of them.
      await client.request("import_mcp", { text: pasteText, layer });
      if (mountedRef.current) onImported(parsedList.length);
    } catch (reason) {
      if (mountedRef.current) setParseError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const saveForm = async () => {
    if (saving || !name.trim() || (transport === "http" ? !url.trim() : !command.trim())) return;
    setFormError("");
    const kv: Record<string, string> = {};
    for (const row of kvRows) {
      const k = row.key.trim();
      if (!k && !row.value.trim()) continue;
      if (!k) {
        setFormError(t("mcp.kvKeyRequired"));
        return;
      }
      kv[k] = row.value;
    }
    const nextOAuth: Record<string, unknown> = { ...(editing?.oauth ?? {}) };
    if (oauthClientId.trim()) nextOAuth.clientId = oauthClientId.trim();
    else delete nextOAuth.clientId;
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
      ...(editing ? { previousName: editing.name } : {}),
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
      if (mountedRef.current) setFormError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  return (
    <Dialog
      open
      // A preset as it came is nothing typed yet.
      closeOnBackdrop={
        !(
          pasteText.trim() ||
          name.trim() !== (preset?.name ?? "") ||
          url.trim() !== (preset?.url ?? "") ||
          command.trim() ||
          JSON.stringify(headerRows.map((r) => [r.key, r.value])) !== JSON.stringify(Object.entries(preset?.headers ?? {})) ||
          envRows.length > 0 ||
          oauthClientId ||
          oauthCallbackPort ||
          oauthCallbackUrl
        )
      }
      onOpenChange={(open) => !open && !saving && onClose()}
      title={editing ? t("mcp.editTitle") : preset ? t("mcp.presetConnect", { name: preset.label }) : t("mcp.addTitle")}
      size="lg"
      closeLabel={t("common.close")}
      footer={
        !editing && addMode === "paste" ? (
          <>
            <Button variant="secondary" disabled={saving} onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" loading={saving} disabled={parsedList.length === 0} onClick={() => void importParsed()}>
              {t("mcp.importAction", { count: parsedList.length })}
            </Button>
          </>
        ) : (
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
        )
      }
    >
      <form
        {...stylex.props(sharedStyles.form)}
        onSubmit={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
            e.preventDefault();
            if (!editing && addMode === "paste") void importParsed();
            else void saveForm();
          }
        }}
      >
        {!editing && owner && hasOthers && (
          <SegmentedControl<"personal" | "shared">
            variant="tray"
            size="md"
            fullWidth
            aria-label={t("mcp.layer")}
            value={layer}
            onChange={setLayer}
            options={[
              { value: "personal", label: t("mcp.layerPersonal") },
              { value: "shared", label: t("mcp.layerShared") },
            ]}
          />
        )}
        {!editing && !preset && (
          <SegmentedControl<"paste" | "form">
            variant="tray"
            size="md"
            fullWidth
            aria-label={t("mcp.addMode")}
            value={addMode}
            onChange={setAddMode}
            options={[
              { value: "paste", label: t("mcp.modePaste") },
              { value: "form", label: t("mcp.modeForm") },
            ]}
          />
        )}

        {!editing && addMode === "paste" ? (
          <>
            <div {...stylex.props(mcpStyles.formField)}>
              <label {...stylex.props(mcpStyles.fieldLabel)} htmlFor="mcp-paste">
                {t("mcp.pasteLabel")}
              </label>
              <TextArea
                id="mcp-paste"
                data-autofocus=""
                inputXstyle={sharedStyles.mono}
                minRows={6}
                maxRows={12}
                value={pasteText}
                onChange={(e) => {
                  parseSeqRef.current += 1;
                  setParsing(false);
                  setPasteText(e.target.value);
                  setParsedList([]);
                  setParseError("");
                }}
                onSubmitShortcut={() => void importParsed()}
                placeholder={t("mcp.pastePlaceholder")}
              />
              {(parsing || pasteText.trim()) && (
                <div {...stylex.props(styles.parseFoot)}>
                  <small {...stylex.props(mcpStyles.fieldHint)}>{parsing ? t("chat.loading") : ""}</small>
                  {pasteText.trim() && (
                    <Button size="sm" variant="secondary" loading={parsing} onClick={() => void parsePaste(pasteText)}>
                      {t("mcp.parseBtn")}
                    </Button>
                  )}
                </div>
              )}
            </div>
            {parseError && <p {...stylex.props(sharedStyles.note, sharedStyles.noteError)}>{parseError}</p>}
            {parsedList.length > 0 && (
              <ScrollArea maxHeight={280} fade>
                <div {...stylex.props(mcpStyles.previewList)}>
                  {parsedList.map((item) => (
                    <div key={item.name} {...stylex.props(styles.previewRow)}>
                      <span {...stylex.props(styles.previewHead)}>
                        <b {...stylex.props(sharedStyles.mono)}>{item.name}</b>
                        <StatusText dot={false} className={stylex.props(styles.pushEnd).className}>
                          {item.transport === "http" ? "HTTP" : "stdio"}
                        </StatusText>
                      </span>
                      <div {...stylex.props(styles.previewSummary, sharedStyles.mono)}>{item.summary}</div>
                      {item.secretKeys.length > 0 && (
                        <small {...stylex.props(mcpStyles.fieldHint)}>{t("mcp.importSecrets", { keys: item.secretKeys.join(", ") })}</small>
                      )}
                    </div>
                  ))}
                </div>
              </ScrollArea>
            )}
          </>
        ) : (
          <>
            <div {...stylex.props(styles.formGrid)}>
              <div {...stylex.props(mcpStyles.formField)}>
                <label {...stylex.props(mcpStyles.fieldLabel)} htmlFor="mcp-name">
                  {t("mcp.name")}
                </label>
                <TextField
                  id="mcp-name"
                  data-autofocus=""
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
                    <TextField id="mcp-cmd" inputXstyle={sharedStyles.mono} value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npx" />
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

            <div {...stylex.props(mcpStyles.formField, styles.kvSection)}>
              <div {...stylex.props(styles.kvHead)}>
                <span {...stylex.props(mcpStyles.fieldLabel)}>{transport === "http" ? t("mcp.headers") : t("mcp.env")}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Icon icon={IconPlusLarge} size={13} />}
                  onClick={() => setKvRows((prev) => [...prev, { id: nextKvId.current++, key: "", value: "" }])}
                >
                  {t("mcp.addKv")}
                </Button>
              </div>
              {kvRows.map((row) => (
                <div key={row.id} {...stylex.props(mcpStyles.kvRow)}>
                  <TextField
                    xstyle={styles.kvKey}
                    inputXstyle={sharedStyles.mono}
                    placeholder={transport === "http" ? "Authorization" : "API_KEY"}
                    value={row.key}
                    onChange={(e) => setKvRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, key: e.target.value } : r)))}
                  />
                  {summarized.has(row.id) ? (
                    // A value a command fills in when connecting (GitHub's comes from its CLI login): said, not shown as shell.
                    <span {...stylex.props(styles.commandValue)}>
                      <span {...stylex.props(styles.commandText)}>{commandSummary(row.value, t)}</span>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setSummarized((prev) => new Set([...prev].filter((id) => id !== row.id)));
                          setEditedRow(row.id);
                        }}
                      >
                        {t("common.edit")}
                      </Button>
                    </span>
                  ) : (
                    <TextField
                      xstyle={mcpStyles.kvVal}
                      inputXstyle={sharedStyles.mono}
                      placeholder={transport === "http" ? "Bearer $" + "{TOKEN}" : "$" + "{MY_TOKEN}"}
                      value={row.value}
                      autoFocus={editedRow === row.id}
                      onFocus={() => setEditedRow(undefined)}
                      onChange={(e) => setKvRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, value: e.target.value } : r)))}
                    />
                  )}
                  <Tooltip content={t("project.envRemoveRow")}>
                    <IconButton
                      icon={IconCrossMedium}
                      size="sm"
                      label={t("project.envRemoveRow")}
                      title=""
                      onClick={() => setKvRows((prev) => prev.filter((r) => r.id !== row.id))}
                    />
                  </Tooltip>
                </div>
              ))}
            </div>

            {transport === "http" && !kvRows.some((r) => r.key.trim().toLowerCase() === "authorization") && (
              <div {...stylex.props(styles.oauthWrap)}>
                <button type="button" {...stylex.props(styles.oauthToggle)} aria-expanded={oauthOpen} onClick={() => setOauthOpen((v) => !v)}>
                  <span>{t("mcp.oauthAdvanced")}</span>
                  <Icon icon={IconChevronDownMedium} size={14} className={stylex.props(styles.oauthChevron, oauthOpen && styles.oauthChevronOpen).className} />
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
                <Icon icon={IconChevronDownMedium} size={14} className={stylex.props(styles.oauthChevron, advancedOpen && styles.oauthChevronOpen).className} />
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
                        <ToggleGroup<keyof McpRoleScope>
                          size="sm"
                          aria-label={t("mcp.scopeLabel")}
                          value={(["main", "session", "run"] as const).filter((role) => scopes[role])}
                          onChange={(next) => {
                            const set = new Set(next);
                            setScopes({ main: set.has("main"), session: set.has("session"), run: set.has("run") });
                          }}
                          items={[
                            { value: "main", label: t("mcp.scopeMain") },
                            { value: "session", label: t("mcp.scopeSession") },
                            { value: "run", label: t("mcp.scopeRun") },
                          ]}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {formError && <p {...stylex.props(sharedStyles.note, sharedStyles.noteError)}>{formError}</p>}
          </>
        )}
      </form>
    </Dialog>
  );
}

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;

/** What a `!command` value does, in words: a saved secret (src/mcp/agent.ts secretCommand), the GitHub CLI's login, or "from a command". */
const commandSummary = (value: string, t: ReturnType<typeof useT>) => {
  const secret = /\/secret-get" --user \S+ --name ([A-Za-z0-9_]+)/.exec(value)?.[1];
  if (secret) return t("mcp.valueFromSecret", { name: secret });
  return /\bgh auth token\b/.test(value) ? t("mcp.valueFromGh") : t("mcp.valueFromCommand");
};

const styles = stylex.create({
  pushEnd: {
    marginLeft: "auto",
  },
  commandValue: {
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
  commandText: {
    overflow: "hidden",
    fontSize: 12.5,
    color: colors.muted,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  parseFoot: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    marginTop: 2,
  },
  previewRow: {
    display: "flex",
    flexDirection: "column",
    gap: 3,
    paddingBlock: 8,
    paddingInline: 10,
    borderRadius: radii.sm,
    backgroundColor: colors.tray,
  },
  previewHead: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    fontSize: 12,
  },
  previewSummary: {
    fontSize: 12,
    lineHeight: "17px",
    color: colors.ink,
    overflowWrap: "anywhere",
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
  kvSection: {
    paddingTop: 12,
    borderTopWidth: 0.5,
    borderTopStyle: "solid",
    borderTopColor: colors.line,
    gap: 8,
  },
  kvHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  kvKey: {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: 180,
    minWidth: 0,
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
