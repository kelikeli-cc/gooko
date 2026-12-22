// Everything the PR follow-up needs about one pull request, in one GraphQL query through `gh`.
import { run } from "./common.ts";

export interface PrNote {
  readonly id: number;
  readonly author: string;
  /** GitHub App accounts (`__typename` Bot). */
  readonly bot: boolean;
  /** OWNER, MEMBER, COLLABORATOR, CONTRIBUTOR, NONE… (who the author is to the repository). */
  readonly association: string;
  readonly body: string;
  readonly at: number;
  readonly url?: string;
}

export interface PrCheckRun {
  /** "<workflow> / <job>" for check runs (two workflows may both have a "lint"), the context for commit statuses. */
  readonly name: string;
  /** SUCCESS, FAILURE, NEUTRAL, SKIPPED, CANCELLED, TIMED_OUT…, or PENDING while it has no conclusion yet. */
  readonly result: string;
  readonly url: string;
  readonly at: number;
}

export interface PrSnapshot {
  readonly number: number;
  readonly url: string;
  /** OPEN, DRAFT, MERGED or CLOSED. */
  readonly state: string;
  readonly head: string;
  /** MERGEABLE, CONFLICTING or UNKNOWN (GitHub still computing it, e.g. right after a push). */
  readonly mergeable: string;
  readonly reviewDecision: string | null;
  /** The account `gh` is logged in with: what it writes is the session's own. */
  readonly viewer: string;
  /** Who opened it. */
  readonly author: string;
  readonly createdAt: number;
  /** False when a list hit its page size: some checks or threads may be missing. */
  readonly complete: boolean;
  readonly checks: readonly PrCheckRun[];
  readonly threads: readonly {
    readonly id: string;
    readonly resolved: boolean;
    readonly path: string;
    readonly line: number | null;
    readonly comments: readonly PrNote[];
  }[];
  readonly comments: readonly PrNote[];
  readonly reviews: readonly (PrNote & { readonly state: string })[];
}

/** `owner/name` and number of a GitHub PR URL. */
export function parsePrUrl(url: string): { readonly owner: string; readonly name: string; readonly number: number } | undefined {
  const match = /github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/.exec(url);
  return match ? { owner: match[1]!, name: match[2]!, number: Number(match[3]) } : undefined;
}

export async function fetchPrSnapshot(url: string, env?: NodeJS.ProcessEnv): Promise<PrSnapshot> {
  const parts = parsePrUrl(url);
  if (!parts) throw new Error(`not a GitHub PR URL: ${url}`);
  const { stdout } = await run(
    "gh",
    ["api", "graphql", "-f", `owner=${parts.owner}`, "-f", `name=${parts.name}`, "-F", `number=${parts.number}`, "-f", `query=${SNAPSHOT_QUERY}`],
    { env, timeout: 60_000, maxBuffer: 20 * 1024 * 1024 },
  );
  return parsePrSnapshot(JSON.parse(stdout));
}

interface RawNote {
  databaseId: number;
  author: { login: string; __typename?: string } | null;
  authorAssociation?: string;
  body: string;
  createdAt?: string;
  submittedAt?: string;
  url?: string;
}

interface RawContext {
  name?: string;
  context?: string;
  conclusion?: string | null;
  status?: string;
  state?: string;
  detailsUrl?: string;
  targetUrl?: string;
  startedAt?: string;
  createdAt?: string;
  checkSuite?: { workflowRun?: { workflow?: { name?: string } } | null } | null;
}

interface RawPr {
  number: number;
  url: string;
  state: string;
  isDraft: boolean;
  author?: { login: string } | null;
  createdAt?: string;
  mergeable: string;
  reviewDecision?: string | null;
  headRefOid: string;
  reviewThreads: {
    pageInfo: { hasPreviousPage: boolean };
    nodes: { id: string; isResolved: boolean; path: string; line: number | null; comments: { nodes: RawNote[] } }[];
  };
  comments: { nodes: RawNote[] };
  reviews: { nodes: (RawNote & { state: string })[] };
  commits: { nodes: { commit: { statusCheckRollup: { contexts: { pageInfo: { hasNextPage: boolean }; nodes: RawContext[] } } | null } }[] };
}

const toNote = (raw: RawNote): PrNote => ({
  id: raw.databaseId,
  author: raw.author?.login ?? "ghost",
  bot: raw.author?.__typename === "Bot",
  association: raw.authorAssociation ?? "NONE",
  body: raw.body ?? "",
  at: Date.parse(raw.createdAt ?? raw.submittedAt ?? "") || 0,
  ...(raw.url ? { url: raw.url } : {}),
});

export function parsePrSnapshot(json: unknown): PrSnapshot {
  const data = (json as { data?: { viewer?: { login?: string }; repository?: { pullRequest?: RawPr | null } } }).data;
  const pr = data?.repository?.pullRequest;
  if (!pr) throw new Error("GitHub returned no pull request");
  return rawToSnapshot(pr, data?.viewer?.login ?? "");
}

function rawToSnapshot(pr: RawPr, viewer: string): PrSnapshot {
  const rollup = pr.commits.nodes[0]?.commit.statusCheckRollup;
  return {
    number: pr.number,
    url: pr.url,
    state: pr.isDraft && pr.state === "OPEN" ? "DRAFT" : pr.state,
    head: pr.headRefOid,
    mergeable: pr.mergeable,
    reviewDecision: pr.reviewDecision ?? null,
    viewer,
    author: pr.author?.login ?? "",
    createdAt: Date.parse(pr.createdAt ?? "") || 0,
    // The threads are read from the newest (last:100): older ones beyond them are what a partial answer misses.
    complete: !rollup?.contexts.pageInfo.hasNextPage && !pr.reviewThreads.pageInfo.hasPreviousPage,
    checks: (rollup?.contexts.nodes ?? []).map((node) => {
      // A check run without a conclusion is still queued or running (or waiting for a maintainer to approve fork CI).
      const result = node.conclusion ?? (node.status && node.status !== "COMPLETED" ? "PENDING" : (node.state ?? "PENDING"));
      // A re-run still queued has no start time yet; it is the newest run of its check all the same.
      const at = Date.parse(node.startedAt ?? node.createdAt ?? "") || (result === "PENDING" ? Number.MAX_SAFE_INTEGER : 0);
      const name = [node.checkSuite?.workflowRun?.workflow?.name, node.name ?? node.context ?? "check"].filter(Boolean).join(" / ");
      return { name, result, url: node.detailsUrl ?? node.targetUrl ?? "", at };
    }),
    threads: pr.reviewThreads.nodes.map((thread) => ({
      id: thread.id,
      resolved: thread.isResolved,
      path: thread.path,
      line: thread.line,
      comments: thread.comments.nodes.map(toNote),
    })),
    comments: pr.comments.nodes.map(toNote),
    reviews: pr.reviews.nodes.map((review) => ({ ...toNote(review), state: review.state })),
  };
}

/** Fetches up to 15 PR snapshots in ONE `gh api graphql` subprocess (respecting Gooko's configured proxy/auth). */
export async function fetchPrSnapshotsBatch(urls: readonly string[], env?: NodeJS.ProcessEnv): Promise<Map<string, PrSnapshot>> {
  const result = new Map<string, PrSnapshot>();
  const unique = [...new Set(urls)];
  const parsed = unique
    .map((url) => ({ url, parts: parsePrUrl(url) }))
    .filter((item): item is { url: string; parts: { owner: string; name: string; number: number } } => Boolean(item.parts));
  const CHUNK = 15;
  for (let offset = 0; offset < parsed.length; offset += CHUNK) {
    const slice = parsed.slice(offset, offset + CHUNK);
    const args: string[] = ["api", "graphql"];
    const varDecls: string[] = [];
    const aliases: string[] = [];
    slice.forEach((item, i) => {
      varDecls.push(`$o${i}:String!`, `$r${i}:String!`, `$n${i}:Int!`);
      aliases.push(`p${i}:repository(owner:$o${i},name:$r${i}){pullRequest(number:$n${i}){...PrFields}}`);
      args.push("-f", `o${i}=${item.parts.owner}`, "-f", `r${i}=${item.parts.name}`, "-F", `n${i}=${item.parts.number}`);
    });
    const query = `query(${varDecls.join(",")}){viewer{login} ${aliases.join(" ")}} fragment PrFields on PullRequest{${PR_FIELDS}}`;
    args.push("-f", `query=${query}`);
    let stdout = "";
    try {
      ({ stdout } = await run("gh", args, { env, timeout: 60_000, maxBuffer: 20 * 1024 * 1024 }));
    } catch (error) {
      // GraphQL partial errors exit 1 while still returning valid JSON for the other PRs in `stdout`.
      stdout = typeof (error as { stdout?: unknown })?.stdout === "string" ? (error as { stdout: string }).stdout : "";
    }
    if (stdout) {
      try {
        const body = JSON.parse(stdout) as { data?: Record<string, unknown> };
        const viewer = (body.data?.viewer as { login?: string } | undefined)?.login ?? "";
        slice.forEach((item, i) => {
          const repoObj = body.data?.[`p${i}`] as { pullRequest?: RawPr | null } | undefined;
          if (repoObj?.pullRequest) result.set(item.url, rawToSnapshot(repoObj.pullRequest, viewer));
        });
      } catch {}
    }
  }
  return result;
}

const NOTE = "databaseId author{login __typename} authorAssociation body url";
const PR_FIELDS = `
  number url state isDraft author{login} createdAt mergeable headRefOid reviewDecision
  reviewThreads(last:100){pageInfo{hasPreviousPage} nodes{id isResolved path line comments(last:10){nodes{${NOTE} createdAt}}}}
  comments(last:50){nodes{${NOTE} createdAt}}
  reviews(last:30){nodes{${NOTE} state submittedAt}}
  commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){pageInfo{hasNextPage} nodes{
    ... on CheckRun{name conclusion status detailsUrl startedAt checkSuite{workflowRun{workflow{name}}}}
    ... on StatusContext{context state targetUrl createdAt}}}}}}}
`;
const SNAPSHOT_QUERY = `query($owner:String!,$name:String!,$number:Int!){viewer{login} repository(owner:$owner,name:$name){pullRequest(number:$number){${PR_FIELDS}}}}`;
