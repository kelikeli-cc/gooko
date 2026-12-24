// Which mark goes beside a link or a file: a site's brand, or the kind of document. The rules are one table,
// src/shared/link-icons.json, read by the server (search), the desktop app and the iOS app, which ships the same file
// (apps/ios/Gooko/Features/Chat/List/LinkIconRules.swift); test/fixtures/link-icons.json holds the cases all of them run.
// Keep the table generic: well-known public platforms and usual names of self-hosted ones. What kind of file an
// extension is, and that kind's mark, is in src/shared/file-preview.json.
//
// `sites` is in order, the first rule that fits wins. A rule fits when one of its host conditions holds (`hosts`: the
// whole host; `domains`: it or a subdomain; `labels`: a part of the host before the last) and one of its path
// conditions (`pathStarts`, `pathContains`, `pathMatches`: a regular expression); a side with no condition always
// holds. Hosts and paths are compared in lowercase. With `download`, a link to a file shows the file's kind instead.
// A link no rule fits shows the kind of the file it leads to, if that is one of `downloads`.

import { filePreviewIcon, filePreviewKind } from "./file-preview.ts";
import RULES_JSON from "./link-icons.json" with { type: "json" };

const LINK_ICON_KINDS = [
  "github",
  "gitlab",
  "jira",
  "confluence",
  "linear",
  "figma",
  "notion",
  "slack",
  "discord",
  "googleDrive",
  "gmail",
  "youtube",
  "x",
  "dropbox",
  "airtable",
  "trello",
  "stripe",
  "supabase",
  "vercel",
  "feishu",
  "bilibili",
  "spreadsheet",
  "pdf",
  "document",
  "slides",
  "archive",
  "code",
  "image",
  "video",
  "audio",
] as const;

export type LinkIconKind = (typeof LINK_ICON_KINDS)[number];

interface SiteRule {
  readonly icon: LinkIconKind;
  readonly hosts?: readonly string[];
  readonly domains?: readonly string[];
  readonly labels?: readonly string[];
  readonly pathStarts?: readonly string[];
  readonly pathContains?: readonly string[];
  readonly pathMatches?: string;
  readonly download?: boolean;
}

interface LinkIconRules {
  readonly downloads: readonly LinkIconKind[];
  readonly nameParams: readonly string[];
  readonly sites: readonly SiteRule[];
}

const RULES = RULES_JSON as LinkIconRules;

const SITES = RULES.sites.map((rule) => ({ ...rule, pathRe: rule.pathMatches === undefined ? undefined : new RegExp(rule.pathMatches) }));

/** `raw` as a kind the apps draw; undefined for any other word (another version's server may know more). */
export function asLinkIconKind(raw: string | undefined): LinkIconKind | undefined {
  return LINK_ICON_KINDS.find((kind) => kind === raw);
}

/** The kind of a file by its name or path (code and pictures included); undefined when the name does not say. */
export function resolveFileIconKind(pathOrName: string): LinkIconKind | undefined {
  return asLinkIconKind(filePreviewIcon(filePreviewKind(pathOrName.split(/[?#]/, 1)[0] ?? "")));
}

/** The kind of the document a web link downloads, by its path or a query parameter that names the file. */
function downloadKind(url: URL): LinkIconKind | undefined {
  for (const name of [url.pathname, ...RULES.nameParams.map((param) => url.searchParams.get(param))]) {
    const kind = name ? resolveFileIconKind(name) : undefined;
    if (kind && RULES.downloads.includes(kind)) return kind;
  }
  return undefined;
}

/** Whether `host` is `domain` or a subdomain of it. */
export function matchesDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

function fits(rule: (typeof SITES)[number], host: string, path: string): boolean {
  const { hosts, domains, labels, pathStarts, pathContains, pathRe } = rule;
  const hostFits =
    !(hosts || domains || labels) ||
    hosts?.includes(host) ||
    domains?.some((domain) => matchesDomain(host, domain)) ||
    labels?.some((label) => `.${host}`.includes(`.${label}.`));
  const pathFits =
    !(pathStarts || pathContains || pathRe) ||
    pathStarts?.some((start) => path.startsWith(start)) ||
    pathContains?.some((part) => path.includes(part)) ||
    pathRe?.test(path);
  return Boolean(hostFits && pathFits);
}

/** The mark of an `http(s):` link; undefined for a page no rule knows and for any other scheme. */
export function resolveLinkIconKind(href: string | undefined): LinkIconKind | undefined {
  const url = href ? URL.parse(href) : null;
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return undefined;
  const path = url.pathname.toLowerCase();
  const rule = SITES.find((candidate) => fits(candidate, url.hostname, path));
  if (!rule) return downloadKind(url);
  return (rule.download ? downloadKind(url) : undefined) ?? rule.icon;
}
