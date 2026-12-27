// Add integration: one box to search the popular services or to paste an address, a command or JSON, and what it found.
// A service connects in one press and goes on to its sign-in; the form (McpEditorDialog.tsx) is for setting one up by hand.

import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Dialog } from "@/components/ui/Dialog";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { TextArea } from "@/components/ui/TextArea";
import { sharedStyles } from "@/theme/shared.styles";
import { colors, fontSize, lineHeight } from "@/theme/tokens.stylex";
import type { GookoClient, McpImportPreview, McpServerConfig } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { errorText } from "../settings/queries.ts";
import { IntegrationLogo } from "./IntegrationLogo.tsx";
import { readPastedMcp } from "./import-syntax.ts";
import { type McpLayer, McpLayerField } from "./McpLayerField.tsx";
import { mcpStyles } from "./mcp.styles.ts";
import { DEFAULT_SCOPES, presetAdded, REMOTE_PRESETS, type RemotePreset } from "./presets.ts";

export function McpAddDialog({
  client,
  servers,
  initialText = "",
  onClose,
  onManual,
  onConnected,
  onImported,
}: {
  client: GookoClient;
  servers: readonly McpServerConfig[];
  /** What the person searched the page for, when it was not there. */
  initialText?: string;
  onClose: () => void;
  onManual: () => void;
  onConnected: (preset: RemotePreset) => void;
  onImported: () => void;
}) {
  const t = useT();
  const [layer, setLayer] = useState<McpLayer>("personal");
  const [text, setText] = useState(initialText);
  const [preview, setPreview] = useState<{ text: string; servers: readonly McpImportPreview[] }>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const pasted = readPastedMcp(
    text,
    servers.map((server) => server.name),
  );
  const json = pasted.kind === "import" ? pasted.text : "";
  const found = preview && preview.text === json ? preview.servers : [];

  // The server reads what would be added, once the typing stops.
  const read = useEffectEvent(async (asked: string, live: () => boolean) => {
    try {
      const res = await client.request("mcp.parseImport", { text: asked, layer });
      if (live()) setPreview({ text: asked, servers: res.servers });
    } catch (reason) {
      if (live()) setError(errorText(reason));
    }
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: the layer decides which names are taken
  useEffect(() => {
    if (!json) return;
    let live = true;
    const timer = setTimeout(() => void read(json, () => live), 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [json, layer]);

  const run = async (what: string, ask: () => Promise<unknown>, done: () => void) => {
    if (busy) return;
    setBusy(what);
    setError("");
    try {
      await ask();
      if (mounted.current) done();
    } catch (reason) {
      if (mounted.current) setError(errorText(reason));
    } finally {
      if (mounted.current) setBusy("");
    }
  };
  const connect = (preset: RemotePreset) =>
    run(
      preset.name,
      () =>
        client.request("mcp.save", {
          name: preset.name,
          layer,
          create: true,
          transport: "http",
          enabled: true,
          exposure: "codemode",
          // In the person's language: the model reads it either way.
          description: t(`mcp.preset.${preset.name}`),
          scopes: DEFAULT_SCOPES,
          url: preset.url,
          ...(preset.headers ? { headers: preset.headers } : {}),
        }),
      () => onConnected(preset),
    );
  // The server reads the text again and seals its credentials: the preview carries none of them.
  const importFound = () => found.length > 0 && void run("import", () => client.request("mcp.import", { text: json, layer }), onImported);

  const query = pasted.kind === "search" ? pasted.query.toLowerCase() : "";
  const services = REMOTE_PRESETS.filter((preset) =>
    [preset.name, preset.label, t(`mcp.preset.${preset.name}`)].some((value) => value.toLowerCase().includes(query)),
  )
    .map((preset) => ({ preset, added: presetAdded(preset, servers) }))
    .sort((a, b) => Number(a.added) - Number(b.added));

  return (
    <Dialog
      open
      closeOnBackdrop={pasted.kind === "search" && !busy}
      onOpenChange={(open) => !open && !busy && onClose()}
      title={t("mcp.addTitle")}
      size="lg"
      closeLabel={t("common.close")}
      error={error}
      footer={
        <>
          <Button variant="ghost" xstyle={styles.manual} disabled={Boolean(busy)} onClick={onManual}>
            {t("mcp.modeForm")}
          </Button>
          <Button variant="secondary" disabled={Boolean(busy)} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          {pasted.kind !== "search" && (
            <Button variant="primary" loading={busy === "import"} disabled={found.length === 0} onClick={importFound}>
              {found.length > 1 ? t("mcp.importAction", { count: found.length }) : t("mcp.connect")}
            </Button>
          )}
        </>
      }
    >
      <div {...stylex.props(sharedStyles.form)}>
        <McpLayerField client={client} value={layer} onChange={setLayer} />
        <TextArea
          data-autofocus=""
          aria-label={t("mcp.addBox")}
          placeholder={t("mcp.addBox")}
          inputXstyle={pasted.kind === "search" ? undefined : sharedStyles.mono}
          spellCheck={false}
          minRows={1}
          maxRows={10}
          value={text}
          error={pasted.kind === "invalid" && t(pasted.what === "json" ? "mcp.invalidImportJson" : "mcp.invalidImportCommand")}
          onChange={(e) => {
            setText(e.target.value);
            setError("");
          }}
          onKeyDown={(e) => {
            // One line is a search or an address: Enter does not start another.
            if (e.key !== "Enter" || e.shiftKey || e.metaKey || e.ctrlKey || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
            if (text.trim().includes("\n") || pasted.kind === "invalid") return;
            e.preventDefault();
            importFound();
          }}
          onSubmitShortcut={importFound}
        />

        <div {...stylex.props(styles.results)}>
          {pasted.kind === "search" ? (
            services.length === 0 ? (
              <p {...stylex.props(mcpStyles.fieldHint, styles.none)}>{t("mcp.addNoMatch", { query: pasted.query })}</p>
            ) : (
              <ScrollArea maxHeight="100%" fade>
                <ul {...stylex.props(styles.services)} aria-label={t("mcp.presetsTitle")}>
                  {services.map(({ preset, added }) => (
                    <li key={preset.name} {...stylex.props(styles.service)}>
                      <IntegrationLogo server={preset} />
                      <span {...stylex.props(styles.text)}>
                        <b {...stylex.props(styles.title)}>{preset.label}</b>
                        <small {...stylex.props(styles.desc)}>{t(`mcp.preset.${preset.name}`)}</small>
                      </span>
                      {added ? (
                        <span {...stylex.props(styles.added)}>{t("mcp.added")}</span>
                      ) : (
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={busy === preset.name}
                          disabled={Boolean(busy)}
                          aria-label={t("mcp.presetConnect", { name: preset.label })}
                          onClick={() => void connect(preset)}
                        >
                          {t("mcp.connect")}
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </ScrollArea>
            )
          ) : (
            found.length > 0 && (
              <ScrollArea maxHeight="100%" fade>
                <div {...stylex.props(mcpStyles.previewList)}>
                  {found.map((item) => {
                    const same = item.alreadyConfigured ? undefined : servers.find((server) => server.url && server.summary === item.summary);
                    return (
                      <Card key={item.name} quiet xstyle={styles.previewRow}>
                        <span {...stylex.props(styles.previewHead)}>
                          <b>{item.name}</b>
                          {item.alreadyConfigured && <Badge>{t("mcp.alreadyAdded")}</Badge>}
                        </span>
                        <div {...stylex.props(styles.previewSummary, sharedStyles.mono)}>{item.summary}</div>
                        {same && <small {...stylex.props(mcpStyles.fieldHint)}>{t("mcp.sameAddress", { name: same.name })}</small>}
                        {item.secretKeys.length > 0 && (
                          <small {...stylex.props(mcpStyles.fieldHint)}>{t("mcp.importSecrets", { keys: item.secretKeys.join(", ") })}</small>
                        )}
                      </Card>
                    );
                  })}
                </div>
              </ScrollArea>
            )
          )}
        </div>
      </div>
    </Dialog>
  );
}

const styles = stylex.create({
  manual: {
    marginInlineEnd: "auto",
  },
  // One height whatever it shows: the dialog is centered, and the box would move under the typing.
  results: {
    height: "min(360px, 50vh)",
  },
  none: {
    margin: 0,
    paddingBlock: 8,
  },
  services: {
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  service: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    minWidth: 0,
    paddingBlock: 8,
    paddingInline: 2,
  },
  text: {
    display: "grid",
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  title: {
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    fontWeight: 500,
    color: colors.strong,
  },
  desc: {
    overflow: "hidden",
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  added: {
    flexShrink: 0,
    paddingInline: 8,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
  previewRow: {
    gap: 4,
    paddingBlock: 10,
    paddingInline: 12,
  },
  previewHead: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    color: colors.strong,
  },
  previewSummary: {
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.ink,
    overflowWrap: "anywhere",
  },
});
