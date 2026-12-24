import { fileURLToPath } from "node:url";
import stylex from "@stylexjs/unplugin";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const KEPT_SHIKI_THEMES = new Set(["github-light", "github-dark"]);

const KEPT_SHIKI_LANGS = new Set([
  "asm",
  "astro",
  "bat",
  "c",
  "clojure",
  "cmake",
  "cpp",
  "csharp",
  "css",
  "csv",
  "dart",
  "diff",
  "docker",
  "dotenv",
  "elixir",
  "erlang",
  "fish",
  "fsharp",
  "go",
  "graphql",
  "groovy",
  "haskell",
  "hcl",
  "html",
  "http",
  "ini",
  "java",
  "javascript",
  "json",
  "jsonc",
  "jsonl",
  "jsx",
  "julia",
  "kotlin",
  "latex",
  "less",
  "lua",
  "makefile",
  "markdown",
  "mdx",
  "mermaid",
  "nginx",
  "nix",
  "objective-c",
  "objective-cpp",
  "ocaml",
  "perl",
  "php",
  "powershell",
  "prisma",
  "proto",
  "python",
  "r",
  "regexp",
  "ruby",
  "rust",
  "scala",
  "scss",
  "shellscript",
  "solidity",
  "sql",
  "svelte",
  "swift",
  "terraform",
  "tex",
  "toml",
  "tsx",
  "typescript",
  "viml",
  "vue",
  "wasm",
  "xml",
  "yaml",
  "zig",
]);

/**
 * Filters a Shiki `const <varName> = [ ... ];` array literal in-place, keeping only entries whose `"id"` is in `kept`.
 */
function filterShikiCatalog(code: string, varName: string, kept: ReadonlySet<string>): string {
  const marker = `const ${varName} = [`;
  const start = code.indexOf(marker);
  if (start === -1) throw new Error(`shiki prune: missing ${marker}`);
  const arrayStart = start + marker.length - 1;
  let depth = 0;
  let inStr = false;
  let escaped = false;
  let arrayEnd = -1;
  for (let i = arrayStart; i < code.length; i += 1) {
    const ch = code[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) {
        arrayEnd = i;
        break;
      }
    }
  }
  if (arrayEnd === -1) throw new Error(`shiki prune: unterminated ${marker}`);

  const body = code.slice(arrayStart + 1, arrayEnd);
  const items: string[] = [];
  let objDepth = 0;
  let objStart = -1;
  inStr = false;
  escaped = false;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === "{") {
      if (objDepth === 0) objStart = i;
      objDepth += 1;
    } else if (ch === "}") {
      objDepth -= 1;
      if (objDepth === 0 && objStart !== -1) {
        const entry = body.slice(objStart, i + 1);
        const idMatch = /"id":\s*"([^"]+)"/.exec(entry);
        if (idMatch && kept.has(idMatch[1])) items.push(entry);
        objStart = -1;
      }
    }
  }
  if (items.length === 0) throw new Error(`shiki prune: matched zero entries for ${varName}`);
  return `${code.slice(0, arrayStart + 1)}\n${items.join(",\n")}\n${code.slice(arrayEnd)}`;
}

/**
 * Keeps only the Shiki themes (`github-light`, `github-dark`) and common coding languages Gooko renders, and swaps
 * the unused default Oniguruma WASM fallback for the JS engine that `@streamdown/code` already uses.
 */
function shikiSubsetPlugin(): Plugin {
  return {
    name: "gooko-shiki-subset",
    transform(code, id) {
      const normalized = id.replace(/\\/g, "/");
      if (!normalized.includes("/shiki/dist/")) return null;
      if (normalized.endsWith("/themes.mjs")) {
        return { code: filterShikiCatalog(code, "bundledThemesInfo", KEPT_SHIKI_THEMES), map: null };
      }
      if (/\/langs-bundle-full-[^/]+\.mjs$/.test(normalized)) {
        return { code: filterShikiCatalog(code, "bundledLanguagesInfo", KEPT_SHIKI_LANGS), map: null };
      }
      if (normalized.endsWith("/bundle-full.mjs")) {
        const stripped = code
          .replace(/import\s+\{[^}]*\}\s+from\s+["']\.\/engine-oniguruma-[^"']+["'];\s*\n?/, "")
          .replace(
            /engine:\s*\(\)\s*=>\s*\([^)]*createOnigurumaEngine\)\(import\(["']shiki\/wasm["']\)\)/,
            'engine: () => import("@shikijs/engine-javascript").then((m) => m.createJavaScriptRegexEngine({ forgiving: true }))',
          );
        return { code: stripped, map: null };
      }
      return null;
    },
  };
}

/** Drops legacy KaTeX `.ttf` and `.woff` fallbacks: Electron 45 (Chromium 140+) always selects `.woff2` first. */
function pruneKatexFallbackFontsPlugin(): Plugin {
  return {
    name: "gooko-prune-katex-fonts",
    generateBundle(_options, bundle) {
      for (const fileName of Object.keys(bundle)) {
        if (/KaTeX_.*\.(ttf|woff)$/.test(fileName)) {
          delete bundle[fileName];
        }
      }
    },
  };
}

export default defineConfig(({ command }) => {
  const isDev = command === "serve";
  return {
    base: "./",
    plugins: [
      stylex.vite({
        dev: isDev,
        devMode: isDev ? "full" : "off",
        runtimeInjection: false,
        useCSSLayers: { before: ["base", "markdown", "cursor"] },
        aliases: {
          "@/*": [fileURLToPath(new URL("./src/*", import.meta.url))],
        },
      }),
      react(),
      shikiSubsetPlugin(),
      pruneKatexFallbackFontsPlugin(),
    ],
    resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
    server: { port: 5199, strictPort: true },
    build: {
      // Electron 45 bundles Chromium 140+ / Node 24, so modern ES2024 output avoids unnecessary downleveling.
      target: "es2024",
      // Lazy-loaded Markdown/Shiki/Mermaid grammar chunks legitimately sit between 500–850 kB.
      chunkSizeWarningLimit: 900,
      // The page's Content-Security-Policy takes no fonts from data: URLs, which small ones would be made into.
      assetsInlineLimit: (file) => (file.endsWith(".woff2") ? false : undefined),
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              { name: "vendor-react", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 30 },
              {
                name: "vendor-code",
                test: /node_modules[\\/](?:@streamdown[\\/]code|shiki[\\/](?!dist[\\/](?:langs|themes))|@shikijs[\\/](?!langs[\\/]|themes[\\/]))/,
                priority: 25,
              },
              {
                name: "vendor-markdown",
                test: /node_modules[\\/](?:streamdown|@streamdown[\\/]cjk|micromark(?:-(?!extension-math\b)[a-z0-9-]+)?|mdast(?:-(?!util-math\b)[a-z0-9-]+)?|remark(?:-(?!math\b)[a-z0-9-]+)?|rehype(?:-(?!katex\b)[a-z0-9-]+)?|unified|hast(?:-(?!util-(?:from-html-isomorphic|to-text)\b)[a-z0-9-]+)?|unist(?:-[a-z0-9-]+)?|vfile(?:-[a-z0-9-]+)?)[\\/]/,
                priority: 20,
              },
              { name: "vendor-editor", test: /node_modules[\\/](@tiptap|prosemirror-[a-z-]+|orderedmap|rope-sequence|w3c-keyname)[\\/]/, priority: 15 },
            ],
          },
        },
      },
    },
  };
});
