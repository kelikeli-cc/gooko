// Streamdown Markdown renderer with CJK emphasis fixes, Shiki syntax highlighting, lazy-loaded KaTeX math &
// Mermaid diagrams (dark/light aware), unified `gooko://` file/fs URI rendering, and streaming local-target protection.
import * as stylex from "@stylexjs/stylex";
import { type ComponentPropsWithoutRef, createContext, memo, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  type DiagramPlugin,
  defaultRehypePlugins,
  type MathPlugin,
  type PluginConfig,
  Streamdown,
  type StreamdownProps,
  type StreamdownTranslations,
} from "streamdown";
import { Skeleton } from "@/components/ui/Skeleton";
import { IconArrowRotateClockwise, IconCheckmark1, IconMinusMedium, IconPlusMedium, IconPullRequest, IconSquareBehindSquare1 } from "@/icons/central";
import { mergeStylexClass } from "@/theme/shared.styles";
import { colors } from "@/theme/tokens.stylex";
import type { FileObject, PrTone } from "../../../../src/protocol.ts";
import { parseGookoUri } from "../../../../src/shared/gooko-uri.ts";
import { resolveLinkIconKind } from "../../../../src/shared/link-icons.ts";
import { isLocalTarget } from "../../../../src/shared/local-target.ts";
import { nextFence } from "../../../../src/shared/markdown-fences.ts";
import type { GookoClient } from "../client.ts";
import { codePlugin } from "../codeHighlighter.ts";
import { isRenderableInlineImageMime, isVideoMime } from "../files/resolver.ts";
import { bareGithubPr, prStateKey } from "../format.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { closeAutolinkEmphasis, remarkBreakTags, remarkLineBreaks, separateNumberedLists } from "../markdownBreaks.ts";
import { cjkEmphasisSpacing, cjkPlugin, remarkDefaults, remarkStripCjkSpacing } from "../markdownCjk.ts";
import { escapeCurrencyDollars } from "../markdownMath.ts";
import { holdStreamingMention, MENTION_TAG, remarkMentions } from "../mentions.ts";
import { isDarkNow, useIsDark } from "../theme.ts";
import { ChatFileChip } from "./ChatFileChip.tsx";
import { ChatImage } from "./ChatImage.tsx";
import { ChatVideo } from "./ChatVideo.tsx";
import { useDiagramSpace } from "./diagramSpace.ts";
import { InlineMark, inlineMark, LinkBrandIcon, MarkGap } from "./LinkBrandIcon.tsx";
import { copyEmailWithToast, LinkHoverPreview, mailtoAddress } from "./LinkHoverPreview.tsx";
import { MarkdownTable } from "./MarkdownTable.tsx";
import { MentionChip, useMentions } from "./MentionChip.tsx";

const BASE_PLUGINS: PluginConfig = {
  cjk: cjkPlugin,
  code: codePlugin,
};

let cachedMath: MathPlugin | null = null;
let mathPromise: Promise<MathPlugin> | null = null;

function loadMathPlugin(): Promise<MathPlugin> {
  if (cachedMath) return Promise.resolve(cachedMath);
  if (!mathPromise) {
    mathPromise = Promise.all([import("@streamdown/math"), import("katex/dist/katex.min.css")])
      .then(([mod]) => {
        cachedMath = mod.createMathPlugin({ singleDollarTextMath: true, errorColor: "var(--muted)" });
        return cachedMath;
      })
      .catch((err) => {
        mathPromise = null;
        throw err;
      });
  }
  return mathPromise;
}

let cachedMermaid: DiagramPlugin | null = null;
let mermaidPromise: Promise<DiagramPlugin> | null = null;

function loadMermaidPlugin(): Promise<DiagramPlugin> {
  if (cachedMermaid) return Promise.resolve(cachedMermaid);
  if (!mermaidPromise) {
    mermaidPromise = import("@streamdown/mermaid")
      .then((mod) => {
        cachedMermaid = mod.createMermaidPlugin();
        return cachedMermaid;
      })
      .catch((err) => {
        mermaidPromise = null;
        throw err;
      });
  }
  return mermaidPromise;
}

const MATH_SYNTAX_RE = /\$\$|\$[^$\n]+\$|\\\[|\\\(|\\begin\{/;
const MERMAID_FENCE_RE = /(?:^|\n)[ \t>]*(?:`{3,}|~{3,})\s*mermaid\b/i;

/** Code keeps copy; Mermaid keeps copy + pan/zoom; tables get their own copy button (MarkdownTable), no toolbar. */
const CONTROLS = {
  table: false,
  code: { copy: true, download: false },
  mermaid: { copy: true, download: false, fullscreen: false, panZoom: true },
} as const;
/** Its buttons with the app's icons; markdown.css sizes them. */
const ICONS: StreamdownProps["icons"] = {
  CheckIcon: IconCheckmark1,
  CopyIcon: IconSquareBehindSquare1,
  RotateCcwIcon: IconArrowRotateClockwise,
  ZoomInIcon: IconPlusMedium,
  ZoomOutIcon: IconMinusMedium,
};

interface MdastNode {
  type?: string;
  url?: string;
  identifier?: string;
  children?: MdastNode[];
}

function pendingTargetName(raw: string): string {
  const clean = raw.split(/[?#]/)[0] ?? raw;
  return clean.replace(/\/+$/, "").split("/").pop() || clean;
}

/**
 * Active ONLY while `streaming === true` (before server AST rewrite runs on persistence).
 * Rewrites local/relative image, link, and reference-definition targets to `gooko://pending?...`
 * so Streamdown renders quiet placeholders without `[Image blocked]` flicker or 404 requests.
 */
function remarkStreamingLocalTargets() {
  return (tree: MdastNode) => {
    const imageRefIds = new Set<string>();
    const collectImgRefs = (node: MdastNode) => {
      if (node.type === "imageReference" && typeof node.identifier === "string") {
        imageRefIds.add(node.identifier.toLowerCase());
      }
      if (Array.isArray(node.children)) {
        for (const child of node.children) collectImgRefs(child);
      }
    };
    collectImgRefs(tree);
    const walk = (node: MdastNode) => {
      if ((node.type === "image" || node.type === "link" || node.type === "definition") && typeof node.url === "string" && isLocalTarget(node.url)) {
        const isImg =
          node.type === "image" || (node.type === "definition" && typeof node.identifier === "string" && imageRefIds.has(node.identifier.toLowerCase()));
        const kind = isImg ? "img" : "link";
        node.url = `gooko://pending?kind=${kind}&name=${encodeURIComponent(pendingTargetName(node.url))}`;
      }
      if (Array.isArray(node.children)) {
        for (const child of node.children) walk(child);
      }
    };
    walk(tree);
  };
}

const STATIC_REMARK_PLUGINS = [...remarkDefaults, remarkBreakTags, remarkStripCjkSpacing];
const STREAMING_REMARK_PLUGINS = [...STATIC_REMARK_PLUGINS, remarkStreamingLocalTargets];

/** An opening bracket or quote, and the full-width marks, which end in a blank of their own. */
const NO_GAP_AFTER = /[([{"'“‘/（［【〔《〈「『、，。；：！？]$/;

interface HastNode {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

/** A link right after one of those gets no space before its mark (`MarkGap`). */
function rehypeTightLinks() {
  const walk = (node: HastNode) => {
    node.children?.forEach((child, i, all) => {
      if (child.tagName === "a" && NO_GAP_AFTER.test(all[i - 1]?.value ?? "")) child.properties = { ...child.properties, dataTight: "" };
      walk(child);
    });
  };
  return walk;
}

// Links open in the default browser (Electron hands them over); Streamdown's own confirmation dialog is off.
const LINKS = { enabled: false } as const;

// Extend Streamdown's default sanitize schema at module scope instead of passing `allowedTags`:
// non-empty `allowedTags` disables Streamdown's incremental streaming block-prefix cache (`Qr`).
// Explicitly allow lowercase `"gooko"` (no trailing colon) in `protocols.href` and `protocols.src`.
const REHYPE_PLUGINS: NonNullable<StreamdownProps["rehypePlugins"]> = (() => {
  const sanitizeEntry = defaultRehypePlugins.sanitize;
  const sanitizeWithGooko = Array.isArray(sanitizeEntry)
    ? ([
        sanitizeEntry[0],
        (() => {
          const base = sanitizeEntry[1] as {
            tagNames?: string[];
            attributes?: Record<string, unknown>;
            protocols?: { href?: string[]; src?: string[]; [key: string]: unknown };
            [key: string]: unknown;
          };
          const baseHref = base?.protocols?.href ?? ["http", "https", "irc", "ircs", "mailto", "xmpp", "tel", "streamdown"];
          const baseSrc = base?.protocols?.src ?? ["http", "https", "streamdown"];
          return {
            ...base,
            tagNames: [...(base?.tagNames ?? []), MENTION_TAG],
            attributes: { ...base?.attributes, [MENTION_TAG]: ["target"] },
            protocols: {
              ...base?.protocols,
              href: baseHref.includes("gooko") ? baseHref : [...baseHref, "gooko"],
              src: baseSrc.includes("gooko") ? baseSrc : [...baseSrc, "gooko"],
            },
          };
        })(),
      ] as (typeof defaultRehypePlugins)["sanitize"])
    : sanitizeEntry;
  return [defaultRehypePlugins.raw, sanitizeWithGooko, defaultRehypePlugins.undoubleClobberPrefix, defaultRehypePlugins.harden, rehypeTightLinks];
})();

/** The text rewrites run before Streamdown parses a reply (each one leaves fenced code as written). */
function prepareMarkdown(text: string): string {
  return escapeCurrencyDollars(cjkEmphasisSpacing(closeAutolinkEmphasis(separateNumberedLists(text))));
}

/** Tracks fenced-code state across completed lines so streaming preprocessing runs in O(tail) instead of O(N). */
interface PrepCache {
  rawPrefix: string;
  preparedPrefix: string;
  fence: string | undefined;
  lastLine: string;
}

/** The fence open after `text` (its opening marker, which `transformChunk` writes back above the next chunk). */
function advanceFence(fence: string | undefined, text: string): string | undefined {
  let state = fence;
  for (const line of text.split("\n")) state = nextFence(state, line);
  return state;
}

// Matches `NOT_TEXT` in `markdownBreaks.ts` so `transformChunk` can carry list-separation context without echoing a closing fence line.
const PREV_NOT_TEXT = /^(\s|[-*+][ \t]|\d{1,9}[.)](\s|$)|[|>#])/;

function transformChunk(chunk: string, initialFence: string | undefined, prevLine: string | undefined): string {
  const needsTextCarry = !initialFence && prevLine !== undefined && prevLine.trim().length > 0 && !PREV_NOT_TEXT.test(prevLine);
  if (!initialFence && !needsTextCarry) {
    return prepareMarkdown(chunk);
  }
  const header = initialFence ? `${initialFence}\n` : "x\n";
  const full = prepareMarkdown(header + chunk);
  const headerOut = prepareMarkdown(header);
  return full.startsWith(headerOut) ? full.slice(headerOut.length) : prepareMarkdown(chunk);
}

function prepareIncremental(raw: string, cacheRef: { current: PrepCache | null }): string {
  const lastNl = raw.lastIndexOf("\n");
  if (lastNl === -1) {
    cacheRef.current = null;
    return prepareMarkdown(raw);
  }
  const nextPrefix = raw.slice(0, lastNl + 1);
  const tail = raw.slice(lastNl + 1);
  const prev = cacheRef.current;
  if (prev && nextPrefix === prev.rawPrefix) {
    return prev.preparedPrefix + transformChunk(tail, prev.fence, prev.lastLine);
  }
  if (prev && nextPrefix.startsWith(prev.rawPrefix)) {
    const delta = nextPrefix.slice(prev.rawPrefix.length);
    const preparedDelta = transformChunk(delta, prev.fence, prev.lastLine);
    const fenceAfter = advanceFence(prev.fence, delta.slice(0, -1));
    const prevNl = nextPrefix.lastIndexOf("\n", nextPrefix.length - 2);
    const nextLastLine = nextPrefix.slice(prevNl + 1, -1);
    const nextCache: PrepCache = {
      rawPrefix: nextPrefix,
      preparedPrefix: prev.preparedPrefix + preparedDelta,
      fence: fenceAfter,
      lastLine: nextLastLine,
    };
    cacheRef.current = nextCache;
    return nextCache.preparedPrefix + transformChunk(tail, nextCache.fence, nextCache.lastLine);
  }
  const preparedPrefix = prepareMarkdown(nextPrefix);
  const prevNl = nextPrefix.lastIndexOf("\n", nextPrefix.length - 2);
  const nextCache: PrepCache = {
    rawPrefix: nextPrefix,
    preparedPrefix,
    fence: advanceFence(undefined, nextPrefix.slice(0, -1)),
    lastLine: nextPrefix.slice(prevNl + 1, -1),
  };
  cacheRef.current = nextCache;
  return nextCache.preparedPrefix + transformChunk(tail, nextCache.fence, nextCache.lastLine);
}

interface MarkdownRenderEnv {
  client: GookoClient;
  disableLinkPreview?: boolean;
  files?: Readonly<Record<string, FileObject>>;
  t: ReturnType<typeof useT>;
  mentionTargets: ReturnType<typeof useMentions>["targets"];
  onOpenMention: ReturnType<typeof useMentions>["onOpen"];
}

const MarkdownRenderContext = createContext<MarkdownRenderEnv | null>(null);

function MarkdownImg({ src, alt }: { src?: string; alt?: string }) {
  const env = useContext(MarkdownRenderContext);
  if (!env) return null;
  const raw = typeof src === "string" ? src : "";
  const gooko = parseGookoUri(raw);
  if (gooko) {
    if (gooko.kind === "pending") {
      return <Skeleton width={240} height={156} radius={4} xstyle={styles.pendingImg} />;
    }
    if (gooko.kind === "file") {
      const file = env.files?.[gooko.id];
      if (file && isVideoMime(file.mediaType)) {
        return <ChatVideo client={env.client} fileId={file.id} name={alt || file.name} durationMs={file.durationMs} width={file.width} height={file.height} />;
      }
      if (file && !isRenderableInlineImageMime(file.mediaType)) {
        return (
          <>
            <MarkGap />
            <ChatFileChip client={env.client} file={file} fileId={gooko.id} name={alt || file.name} label={alt || file.name} variant="inline" />
          </>
        );
      }
      return <ChatImage client={env.client} fileId={gooko.id} file={file} alt={alt} mimeType={file?.mediaType} width={file?.width} height={file?.height} />;
    }
    if (gooko.kind === "fs") {
      if (gooko.fsKind === "dir") return alt ? <span>{alt}</span> : null;
      if (/\.svg$/i.test(gooko.path)) {
        return (
          <>
            <MarkGap />
            <ChatFileChip client={env.client} path={gooko.path} label={alt || undefined} variant="inline" />
          </>
        );
      }
      return <ChatImage client={env.client} fsPath={gooko.path} alt={alt} />;
    }
    return alt ? <span>{alt}</span> : null;
  }
  if (raw.startsWith("streamdown:")) {
    return alt ? <span>{alt}</span> : null;
  }
  // A picture on another server is never loaded (the page's CSP refuses it too): its address could carry what a web
  // page told the assistant to leak, and the request tells that server who is reading. It shows as a link.
  if (/^(?:https?:)?\/\//i.test(raw)) {
    const href = raw.startsWith("//") ? `https:${raw}` : raw;
    return <MarkdownLink href={href}>{alt || hostOf(href)}</MarkdownLink>;
  }
  // Unresolved local/relative targets are rendered as plain text (never 404 or leak local paths).
  return alt ? <span>{alt}</span> : null;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function MarkdownLink({ href, children: linkChildren, "data-tight": tight, ...rest }: { href?: string; children?: ReactNode; "data-tight"?: string }) {
  const env = useContext(MarkdownRenderContext);
  if (!env) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" {...rest}>
        {linkChildren}
      </a>
    );
  }
  const gap = tight === undefined && <MarkGap />;
  const rawHref = typeof href === "string" ? href : "";
  // Intercept ALL `gooko:` URIs before any `<a href>` so unknown schemes (e.g. `gooko://pair#...`) never open externally.
  const gooko = parseGookoUri(rawHref);
  if (gooko) {
    if (gooko.kind === "pending") {
      return <span {...stylex.props(styles.pendingLink)}>{linkChildren}</span>;
    }
    if (gooko.kind === "file") {
      const file = env.files?.[gooko.id];
      return (
        <>
          {gap}
          <ChatFileChip client={env.client} file={file} fileId={gooko.id} path={file?.sourcePath} label={linkChildren} variant="inline" />
        </>
      );
    }
    if (gooko.kind === "fs") {
      return (
        <>
          {gap}
          <ChatFileChip client={env.client} path={gooko.path} isDir={gooko.fsKind === "dir"} label={linkChildren} variant="inline" />
        </>
      );
    }
    return <span>{linkChildren}</span>;
  }
  // An email address copies on click; writing to it is in the right-click menu.
  const email = mailtoAddress(rawHref);
  if (email) {
    return (
      <a
        href={rawHref}
        {...rest}
        onClick={(event) => {
          event.preventDefault();
          copyEmailWithToast(email, env.t);
        }}
      >
        {linkChildren}
      </a>
    );
  }
  // Unrewritten local/relative links stay plain text (server only rewrites verified paths to `gooko://`).
  if (!rawHref || (!/^(?:https?:)?\/\//i.test(rawHref) && !rawHref.startsWith("#"))) {
    return <span>{linkChildren}</span>;
  }
  const pr = bareGithubPr(href, childText(linkChildren));
  if (pr) {
    const known = env.client.conversations.find((c) => c.pr && c.pr.number === pr.number && pr.url.startsWith(c.pr.url))?.pr;
    const mark = (
      <>
        <InlineMark>
          <Icon icon={IconPullRequest} size={18} className={stylex.props(inlineMark.icon, styles.prIcon, known && PR_ICON_TONE[known.tone]).className} />
        </InlineMark>
        {pr.label}
      </>
    );
    const name = known ? `${pr.label} · ${env.t(prStateKey(known.tone))}` : pr.label;
    return (
      <>
        {gap}
        {env.disableLinkPreview ? (
          <a href={href} target="_blank" rel="noopener noreferrer" {...rest} data-pr-link="" aria-label={name} {...stylex.props(styles.prLink)}>
            {mark}
          </a>
        ) : (
          <LinkHoverPreview href={href} {...rest} data-pr-link="" aria-label={name} {...stylex.props(styles.prLink)}>
            {mark}
          </LinkHoverPreview>
        )}
      </>
    );
  }
  const iconKind = resolveLinkIconKind(href);
  if (env.disableLinkPreview) {
    return (
      <>
        {iconKind && gap}
        <a href={href} target="_blank" rel="noopener noreferrer" {...rest}>
          {iconKind && (
            <InlineMark>
              <LinkBrandIcon kind={iconKind} />
            </InlineMark>
          )}
          {linkChildren}
        </a>
      </>
    );
  }
  return (
    <>
      {iconKind && gap}
      <LinkHoverPreview href={href} iconKind={iconKind} {...rest}>
        {linkChildren}
      </LinkHoverPreview>
    </>
  );
}

function MarkdownMention({ target, children: written }: { target?: string; children?: ReactNode }) {
  const env = useContext(MarkdownRenderContext);
  const found = env?.mentionTargets.find((m) => m.id === target);
  return found ? <MentionChip target={found} onOpen={env?.onOpenMention} /> : written;
}

/** A to-do's box in a list: it says how the item stands, as the item's text is beside it and not its label. */
function MarkdownCheckbox({ node: _node, ...props }: ComponentPropsWithoutRef<"input"> & { node?: unknown }) {
  const t = useT();
  return <input {...props} aria-label={t(props.checked ? "chat.todoDone" : "chat.todoOpen")} />;
}

// Stable module-level component map so Streamdown never unmounts/remounts ChatImage/ChatVideo/LinkHoverPreview
// when `files`, `t`, or `mentionTargets` updates across streaming frames or language changes.
const MARKDOWN_COMPONENTS = {
  input: MarkdownCheckbox,
  img: MarkdownImg,
  a: MarkdownLink,
  table: MarkdownTable,
  [MENTION_TAG]: MarkdownMention,
};

/** Isolates `useIsDark()` and Mermaid plugin loading so non-Mermaid Markdown blocks never subscribe to theme changes or remount mid-stream. */
function MermaidBridge({ onState, onFailed }: { onState: (plugin: DiagramPlugin | null, isDark: boolean) => void; onFailed: () => void }) {
  const isDark = useIsDark();
  const [plugin, setPlugin] = useState<DiagramPlugin | null>(() => cachedMermaid);

  useEffect(() => {
    if (cachedMermaid) {
      setPlugin((prev) => prev ?? cachedMermaid);
      return;
    }
    let active = true;
    void loadMermaidPlugin()
      .then((loaded) => {
        if (active) setPlugin(loaded);
      })
      .catch(() => {
        if (active) onFailed();
      });
    return () => {
      active = false;
    };
  }, [onFailed]);

  useEffect(() => {
    onState(plugin, isDark);
  }, [plugin, isDark, onState]);

  return null;
}

export const Markdown = memo(function Markdown({
  client,
  children,
  streaming,
  files,
  disableLinkPreview,
  finalAnswer,
  document,
}: {
  client: GookoClient;
  children: string;
  streaming?: boolean;
  /** Files referenced by `gooko://files/<id>` in `children`, keyed by `FileObject.id`. */
  files?: Readonly<Record<string, FileObject>>;
  /** Disable nested HoverCard link previews (e.g. when Markdown itself is already inside a HoverCard). */
  disableLinkPreview?: boolean;
  /** The answer a turn keeps once it folds: the anchor that keeps the reader's place when it settles (settleAnchor.ts). */
  finalAnswer?: boolean;
  /** A file's text, whose lines may be wrapped by hand: a single newline is a space, not a line break as in a chat. */
  document?: boolean;
}) {
  const t = useT();
  const { targets: mentionTargets, onOpen: onOpenMention } = useMentions();
  const baseRemarks = streaming ? STREAMING_REMARK_PLUGINS : STATIC_REMARK_PLUGINS;
  const remarkPlugins = useMemo(
    () => [
      ...baseRemarks,
      ...(mentionTargets.length > 0 ? [[remarkMentions, mentionTargets] as [typeof remarkMentions, typeof mentionTargets]] : []),
      ...(document ? [] : [remarkLineBreaks]),
    ],
    [baseRemarks, mentionTargets, document],
  );
  const syntaxScanRef = useRef<{ text: string; math: boolean; mermaid: boolean }>({ text: "", math: false, mermaid: false });
  const prevScan = syntaxScanRef.current;
  let needsMath: boolean;
  let needsMermaid: boolean;
  if (prevScan.text.length > 0 && children.startsWith(prevScan.text)) {
    const overlapStart = Math.max(0, prevScan.text.lastIndexOf("\n"));
    const slice = children.slice(overlapStart);
    needsMath = prevScan.math || MATH_SYNTAX_RE.test(slice);
    needsMermaid = prevScan.mermaid || MERMAID_FENCE_RE.test(slice);
  } else {
    needsMath = MATH_SYNTAX_RE.test(children);
    needsMermaid = MERMAID_FENCE_RE.test(children);
  }
  syntaxScanRef.current = { text: children, math: needsMath, mermaid: needsMermaid };
  const translations = useMemo<Partial<StreamdownTranslations>>(
    () => ({
      close: t("common.close"),
      copied: t("tool.copied"),
      copyCode: t("composer.copy"),
      zoomIn: t("media.zoomIn"),
      zoomOut: t("media.zoomOut"),
      resetView: t("media.resetZoom"),
    }),
    [t],
  );
  const [mathPlugin, setMathPlugin] = useState<MathPlugin | null>(() => (needsMath ? cachedMath : null));

  useEffect(() => {
    if (!needsMath) return;
    if (cachedMath) {
      setMathPlugin((prev) => prev ?? cachedMath);
      return;
    }
    let active = true;
    void loadMathPlugin()
      .then((plugin) => {
        if (active) setMathPlugin(plugin);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [needsMath]);

  const [mermaidState, setMermaidState] = useState<{ plugin: DiagramPlugin | null; isDark: boolean }>(() => ({ plugin: cachedMermaid, isDark: isDarkNow() }));
  const handleMermaidState = useCallback((plugin: DiagramPlugin | null, isDark: boolean) => {
    setMermaidState((prev) => (prev.plugin === plugin && prev.isDark === isDark ? prev : { plugin, isDark }));
  }, []);

  // Mermaid itself could not be loaded: the diagram's code stays, and is to be seen.
  const [mermaidFailed, setMermaidFailed] = useState(false);
  const handleMermaidFailed = useCallback(() => setMermaidFailed(true), []);
  const proseRef = useRef<HTMLDivElement>(null);
  useDiagramSpace(proseRef, children, needsMermaid && !streaming && !mermaidFailed);

  const plugins = useMemo<PluginConfig>(() => {
    const withMath = needsMath && mathPlugin ? { ...BASE_PLUGINS, math: mathPlugin } : BASE_PLUGINS;
    return needsMermaid && mermaidState.plugin ? { ...withMath, mermaid: mermaidState.plugin } : withMath;
  }, [needsMath, mathPlugin, needsMermaid, mermaidState.plugin]);

  const mermaidOptions = useMemo(
    () =>
      needsMermaid
        ? {
            config: {
              theme: mermaidState.isDark ? "dark" : "default",
              fontFamily: "var(--font)",
              securityLevel: "strict",
            },
          }
        : undefined,
    [needsMermaid, mermaidState.isDark],
  );

  const renderEnv = useMemo<MarkdownRenderEnv>(
    () => ({ client, disableLinkPreview, files, t, mentionTargets, onOpenMention }),
    [client, disableLinkPreview, files, t, mentionTargets, onOpenMention],
  );

  // Latch streaming mode once mounted while streaming so turn completion flips `isAnimating` off in place
  // without unmounting memoized block nodes or re-parsing/re-highlighting the entire message AST.
  const [latchedStreaming, setLatchedStreaming] = useState(Boolean(streaming));
  if (streaming && !latchedStreaming) setLatchedStreaming(true);

  const prepCacheRef = useRef<PrepCache | null>(null);
  const withHeldMention = streaming ? holdStreamingMention(children, mentionTargets) : children;
  const prepared = streaming ? prepareIncremental(withHeldMention, prepCacheRef) : prepareMarkdown(withHeldMention);
  const mode = latchedStreaming ? "streaming" : "static";

  return (
    <MarkdownRenderContext value={renderEnv}>
      {needsMermaid && <MermaidBridge onState={handleMermaidState} onFailed={handleMermaidFailed} />}
      <div
        ref={proseRef}
        {...mergeStylexClass("gooko-prose", stylex.props(styles.prose))}
        data-streaming={streaming ? "" : undefined}
        data-final-answer={finalAnswer ? "" : undefined}
      >
        <Streamdown
          mode={mode}
          isAnimating={Boolean(streaming)}
          data-theme={needsMermaid ? (mermaidState.isDark ? "dark" : "light") : undefined}
          controls={CONTROLS}
          icons={ICONS}
          translations={translations}
          linkSafety={LINKS}
          plugins={plugins}
          mermaid={mermaidOptions}
          components={MARKDOWN_COMPONENTS}
          remarkPlugins={remarkPlugins}
          rehypePlugins={REHYPE_PLUGINS}
        >
          {prepared}
        </Streamdown>
      </div>
    </MarkdownRenderContext>
  );
});

const styles = stylex.create({
  prLink: {
    fontWeight: 500,
  },
  prIcon: {
    color: colors.muted,
  },
  prOpen: { color: colors.ok },
  prMerged: { color: colors.merged },
  prFailed: { color: colors.warn },
  pendingImg: {
    marginBlock: 8,
    marginInline: 0,
  },
  pendingLink: {
    color: colors.muted,
    opacity: 0.72,
  },
  prose: {
    width: "100%",
    maxWidth: "100%",
    minWidth: 0,
    overflowWrap: "break-word",
  },
});

/** The text of a link's children (a bare URL's text is the URL). */
function childText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  return Array.isArray(node) ? node.map(childText).join("") : "";
}

const PR_ICON_TONE: Partial<Record<PrTone, (typeof styles)[keyof typeof styles]>> = {
  open: styles.prOpen,
  merged: styles.prMerged,
  failed: styles.prFailed,
};
