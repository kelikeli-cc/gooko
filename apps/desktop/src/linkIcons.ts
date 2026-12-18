// Generic URL & file-path classifier for inline Markdown links and file chips.
// Keep rules strictly generic (well-known public platforms, standard self-hosted patterns, and file extensions).

export type LinkIconKind =
  | "github"
  | "gitlab"
  | "jira"
  | "confluence"
  | "linear"
  | "figma"
  | "notion"
  | "slack"
  | "discord"
  | "googleDrive"
  | "gmail"
  | "youtube"
  | "x"
  | "dropbox"
  | "airtable"
  | "trello"
  | "stripe"
  | "supabase"
  | "vercel"
  | "feishu"
  | "spreadsheet"
  | "pdf"
  | "document"
  | "slides"
  | "archive"
  | "code"
  | "image";

const SPREADSHEET_EXTS = new Set(["xlsx", "xls", "xlsm", "xlsb", "csv", "tsv", "numbers", "ods"]);
const PDF_EXTS = new Set(["pdf"]);
const DOCUMENT_EXTS = new Set(["docx", "doc", "rtf", "pages", "odt"]);
const SLIDES_EXTS = new Set(["pptx", "ppt", "key", "odp"]);
const ARCHIVE_EXTS = new Set(["zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar", "dmg", "pkg"]);
const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg", "heic", "avif", "bmp"]);
const CODE_EXTS = new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "swift",
  "py",
  "rs",
  "go",
  "java",
  "kt",
  "rb",
  "c",
  "cc",
  "cpp",
  "h",
  "hpp",
  "cs",
  "php",
  "sh",
  "zsh",
  "bash",
  "json",
  "yaml",
  "yml",
  "toml",
  "sql",
  "css",
  "scss",
  "html",
  "xml",
  "md",
  "mdx",
  "txt",
  "log",
]);

function extractExtension(value: string): string | undefined {
  const base = value.split("/").pop()?.trim() ?? "";
  if (!base || (base.startsWith(".") && !base.slice(1).includes("."))) return undefined;
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return undefined;
  return base.slice(dot + 1).toLowerCase();
}

/** Classifies a local/host file path by its extension (includes code & image files for file chips). */
export function resolveFileIconKind(path: string): LinkIconKind | undefined {
  const clean = path.split(/[?#]/, 1)[0] ?? path;
  const ext = extractExtension(clean);
  if (!ext) return undefined;
  if (SPREADSHEET_EXTS.has(ext)) return "spreadsheet";
  if (PDF_EXTS.has(ext)) return "pdf";
  if (DOCUMENT_EXTS.has(ext)) return "document";
  if (SLIDES_EXTS.has(ext)) return "slides";
  if (ARCHIVE_EXTS.has(ext)) return "archive";
  if (IMAGE_EXTS.has(ext)) return "image";
  if (CODE_EXTS.has(ext)) return "code";
  return undefined;
}

function resolveDownloadExtension(url: URL): LinkIconKind | undefined {
  const candidates = [
    url.pathname,
    url.searchParams.get("filename"),
    url.searchParams.get("file"),
    url.searchParams.get("name"),
    url.searchParams.get("download"),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const ext = extractExtension(candidate);
    if (!ext) continue;
    if (SPREADSHEET_EXTS.has(ext)) return "spreadsheet";
    if (PDF_EXTS.has(ext)) return "pdf";
    if (DOCUMENT_EXTS.has(ext)) return "document";
    if (SLIDES_EXTS.has(ext)) return "slides";
    if (ARCHIVE_EXTS.has(ext)) return "archive";
  }
  return undefined;
}

function matchesDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

const JIRA_BROWSE_RE = /\/browse\/[A-Z][A-Z0-9_]+-\d+/i;

/** Classifies an external `http(s):` URL into a brand or downloadable-document icon kind. */
export function resolveLinkIconKind(href: string | undefined): LinkIconKind | undefined {
  if (!href) return undefined;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;

  const host = url.hostname.toLowerCase();
  const path = url.pathname.toLowerCase();

  // GitHub: keep the Octocat for repo/code/PR/issue links; allow downloadable release/raw artifacts to show their file icon.
  if (host === "raw.githubusercontent.com") {
    return resolveDownloadExtension(url) ?? "github";
  }
  if (matchesDomain(host, "github.com")) {
    if (path.includes("/releases/download/")) {
      return resolveDownloadExtension(url) ?? "github";
    }
    return "github";
  }

  // GitLab (cloud and self-hosted `gitlab.*`)
  if (matchesDomain(host, "gitlab.com") || host.startsWith("gitlab.") || host.includes(".gitlab.")) {
    return "gitlab";
  }

  // Atlassian Cloud: distinguish Confluence (`/wiki/...`) from Jira (`/browse/...`, `/jira/...`, default).
  if (matchesDomain(host, "atlassian.net")) {
    if (path.startsWith("/wiki") || path.startsWith("/display/")) return "confluence";
    return "jira";
  }

  // Self-hosted Confluence & Jira patterns
  if (host.startsWith("confluence.") || host.includes(".confluence.") || path.startsWith("/wiki/spaces/") || path.includes("/pages/viewpage.action")) {
    return "confluence";
  }
  if (host.startsWith("jira.") || host.includes(".jira.") || JIRA_BROWSE_RE.test(url.pathname)) {
    return "jira";
  }

  // Google Workspace
  if (host === "docs.google.com") {
    if (path.startsWith("/spreadsheets")) return "spreadsheet";
    if (path.startsWith("/presentation")) return "slides";
    if (path.startsWith("/document")) return "document";
    return "googleDrive";
  }
  if (host === "sheets.google.com") return "spreadsheet";
  if (host === "slides.google.com") return "slides";
  if (host === "drive.google.com") return "googleDrive";
  if (host === "mail.google.com") return "gmail";

  // Feishu / Lark
  if (matchesDomain(host, "feishu.cn") || matchesDomain(host, "larksuite.com") || matchesDomain(host, "larkoffice.com")) {
    if (path.startsWith("/sheets") || path.startsWith("/base")) return "spreadsheet";
    if (path.startsWith("/slides")) return "slides";
    if (path.startsWith("/docx") || path.startsWith("/docs")) return "document";
    return "feishu";
  }

  // Known SaaS & developer platforms
  if (matchesDomain(host, "linear.app")) return "linear";
  if (matchesDomain(host, "figma.com")) return "figma";
  if (matchesDomain(host, "notion.so") || matchesDomain(host, "notion.site")) return "notion";
  if (matchesDomain(host, "slack.com")) return "slack";
  if (matchesDomain(host, "discord.com") || matchesDomain(host, "discord.gg")) return "discord";
  if (matchesDomain(host, "youtube.com") || host === "youtu.be") return "youtube";
  if (matchesDomain(host, "x.com") || matchesDomain(host, "twitter.com")) return "x";
  if (matchesDomain(host, "dropbox.com")) return "dropbox";
  if (matchesDomain(host, "airtable.com")) return "airtable";
  if (matchesDomain(host, "trello.com")) return "trello";
  if (matchesDomain(host, "stripe.com")) return "stripe";
  if (matchesDomain(host, "supabase.com")) return "supabase";
  if (matchesDomain(host, "vercel.com") || matchesDomain(host, "vercel.app")) return "vercel";

  // Downloadable document/archive links on any host (e.g. CDN or signed storage URLs)
  return resolveDownloadExtension(url);
}
