// Desktop Streamdown `gooko://` protocol allowlist, `parseGookoUri`, and `humanizeGookoUris` verification.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import type { FileObject } from "../src/protocol.ts";
import { humanizeGookoUris, parseGookoUri } from "../src/shared/gooko-uri.ts";

const desktopRequire = createRequire(new URL("../apps/desktop/package.json", import.meta.url));
const React = desktopRequire("react") as {
  createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => unknown;
};
const { renderToStaticMarkup } = desktopRequire("react-dom/server") as {
  renderToStaticMarkup: (element: unknown) => string;
};

interface StreamdownModule {
  readonly Streamdown: unknown;
  readonly defaultRehypePlugins: {
    readonly raw: unknown;
    readonly sanitize: [unknown, Record<string, unknown>];
    readonly undoubleClobberPrefix: unknown;
    readonly harden: unknown;
  };
}

async function loadStreamdown(): Promise<StreamdownModule> {
  return (await import(new URL("../apps/desktop/node_modules/streamdown/dist/index.js", import.meta.url).href)) as StreamdownModule;
}

test("Streamdown without gooko protocol allowlist strips gooko:// URLs in rehype-sanitize", async () => {
  const { Streamdown } = await loadStreamdown();
  const seen: [string, string | undefined][] = [];
  const fileId = "a".repeat(64);
  const md = `[report](gooko://files/${fileId}#L10-L20) ![shot](gooko://files/${fileId})`;
  const html = renderToStaticMarkup(
    React.createElement(
      Streamdown,
      {
        mode: "static",
        components: {
          a: ({ href, children }: { href?: string; children?: unknown }) => {
            seen.push(["a", href]);
            return React.createElement("a", { href }, children);
          },
          img: ({ src, alt }: { src?: string; alt?: string }) => {
            seen.push(["img", src]);
            return React.createElement("img", { src, alt });
          },
        },
      },
      md,
    ),
  );
  // Default sanitize + harden strips `gooko://` so neither `a` nor `img` receives the URI and Streamdown outputs `[blocked]`.
  assert.deepEqual(seen, []);
  assert.ok(html.includes("[blocked]"));
  assert.ok(html.includes("[Image blocked: shot]"));
});

test("Streamdown with lowercase 'gooko' added to sanitize protocols preserves gooko://files, gooko://fs, and gooko://pending", async () => {
  const { Streamdown, defaultRehypePlugins } = await loadStreamdown();
  const [sanitizePlugin, baseSchema] = defaultRehypePlugins.sanitize;
  const protocols = baseSchema.protocols as { href: string[]; src: string[]; [k: string]: unknown };
  const rehypePlugins = [
    defaultRehypePlugins.raw,
    [
      sanitizePlugin,
      {
        ...baseSchema,
        protocols: {
          ...protocols,
          href: [...protocols.href, "gooko"],
          src: [...protocols.src, "gooko"],
        },
      },
    ],
    defaultRehypePlugins.undoubleClobberPrefix,
    defaultRehypePlugins.harden,
  ];
  const fileId = "b".repeat(64);
  const links: string[] = [];
  const imgs: string[] = [];
  const md = [
    `[report](gooko://files/${fileId}#L10-L20)`,
    `[live](gooko://fs?kind=file&path=%2FUsers%2Fme%2Fapp%2Fnotes%281%29.md)`,
    `[pending](gooko://pending?kind=link&name=draft.md)`,
    `![shot](gooko://files/${fileId})`,
    `![liveImg](gooko://fs?kind=file&path=%2Ftmp%2Fpreview.png)`,
    `![pendingImg](gooko://pending?kind=img&name=shot.png)`,
    `[web](https://example.com/page)`,
  ].join("\n\n");

  const html = renderToStaticMarkup(
    React.createElement(
      Streamdown,
      {
        mode: "static",
        rehypePlugins,
        components: {
          a: ({ href, children }: { href?: string; children?: unknown }) => {
            links.push(href ?? "");
            return React.createElement("a", { href }, children);
          },
          img: ({ src, alt }: { src?: string; alt?: string }) => {
            imgs.push(src ?? "");
            return React.createElement("img", { src, alt });
          },
        },
      },
      md,
    ),
  );

  assert.equal(html.includes("[blocked]"), false);
  assert.equal(html.includes("[Image blocked:"), false);
  assert.deepEqual(links, [
    `gooko://files/${fileId}#L10-L20`,
    "gooko://fs?kind=file&path=%2FUsers%2Fme%2Fapp%2Fnotes%281%29.md",
    "gooko://pending?kind=link&name=draft.md",
    "https://example.com/page",
  ]);
  assert.deepEqual(imgs, [`gooko://files/${fileId}`, "gooko://fs?kind=file&path=%2Ftmp%2Fpreview.png", "gooko://pending?kind=img&name=shot.png"]);
});

test("parseGookoUri handles files, fs, pending, and traps unknown gooko schemes; humanizeGookoUris restores readable paths", () => {
  const id = "c".repeat(64);
  assert.deepEqual(parseGookoUri(`GOOKO://files/${id.toUpperCase()}#L12-L24`), {
    kind: "file",
    id,
    fragment: "#L12-L24",
    line: 12,
    lineEnd: 24,
  });
  assert.deepEqual(parseGookoUri("gooko://fs?kind=dir&path=%2FUsers%2Fme%2Fdocs"), {
    kind: "fs",
    path: "/Users/me/docs",
    fsKind: "dir",
  });
  assert.deepEqual(parseGookoUri("gooko://pending?kind=img&name=shot.png"), {
    kind: "pending",
    targetKind: "img",
    name: "shot.png",
  });
  // Pairing or malformed gooko: links must be trapped as unknown (never fall through to openExternal).
  assert.equal(parseGookoUri("gooko://pair#secret")?.kind, "unknown");
  assert.equal(parseGookoUri("gooko://files/not-a-sha")?.kind, "unknown");
  assert.equal(parseGookoUri("https://example.com"), undefined);

  const humanized = humanizeGookoUris(
    `See ![shot](gooko://files/${id}) and [src](gooko://files/${id}#L10) and [live](gooko://fs?kind=file&path=%2FUsers%2Fme%2Fapp.ts#L5)`,
    {
      [id]: { id, name: "shot.png", mediaType: "image/png", size: 100, sourcePath: "/Users/me/shot.png" },
    },
  );
  assert.equal(humanized, "See ![shot](/Users/me/shot.png) and [src](/Users/me/shot.png#L10) and [live](/Users/me/app.ts#L5)");
});

// The cases the iOS app runs too (apps/ios/GookoTests/LinkRulesTests.swift).
test("gooko:// links are read and turned back into paths as on iOS", () => {
  const { files, parse, humanize } = JSON.parse(readFileSync(new URL("./fixtures/gooko-uris.json", import.meta.url), "utf8")) as {
    files: Record<string, FileObject>;
    parse: { uri: string; parsed: Record<string, unknown> | null }[];
    humanize: { why: string; markdown: string; text: string }[];
  };
  for (const { uri, parsed } of parse) {
    // `raw` and `fragment` repeat the input; iOS has no `fragment`.
    const { raw: _raw, fragment: _fragment, ...read } = { raw: "", fragment: "", ...parseGookoUri(uri) };
    assert.deepEqual("kind" in read ? read : null, parsed, uri);
  }
  for (const { why, markdown, text } of humanize) assert.equal(humanizeGookoUris(markdown, files), text, why);
});
