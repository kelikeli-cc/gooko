// The demo's `gh`: answers what Gooko's server asks the GitHub CLI from a file of made-up pull requests, so the demo
// shows them without an account and without a request to GitHub. Anything else fails, as `gh` without a network would.
//   node scripts/demo/gh.mjs <prs.json> <gh arguments…>
import { readFileSync } from "node:fs";

const [file, command, action, ...rest] = process.argv.slice(2);
const prs = JSON.parse(readFileSync(file, "utf8"));
const option = (flag) => rest[rest.indexOf(flag) + 1];
const print = (value) => console.log(JSON.stringify(value));

const graphqlPr = (pr) => ({
  number: pr.number,
  url: pr.url,
  state: pr.state,
  isDraft: false,
  author: pr.author,
  createdAt: pr.createdAt,
  mergeable: pr.mergeable,
  headRefOid: pr.headRefOid,
  reviewDecision: null,
  reviewThreads: { pageInfo: { hasPreviousPage: false }, nodes: [] },
  comments: { nodes: [] },
  reviews: { nodes: [] },
  commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { pageInfo: { hasNextPage: false }, nodes: pr.statusCheckRollup } } } }] },
});

if (command === "auth") {
  console.log("demo");
} else if (command === "pr" && action === "list") {
  print(prs.filter((pr) => pr.headRefName === option("--head")));
} else if (command === "pr" && action === "view") {
  const pr = prs.find((item) => item.url === rest[0] || item.headRefName === rest[0]);
  if (pr) print(pr);
  else process.exitCode = 1;
} else if (command === "api" && action === "graphql") {
  // `n0=128 n1=131`: one alias for each pull request asked for; `number=128`: that one alone.
  const asked = rest.flatMap((arg) => {
    const match = /^(?:n(\d+)|number)=(\d+)$/.exec(arg);
    return match ? [{ alias: match[1] === undefined ? "repository" : `p${match[1]}`, pr: prs.find((pr) => pr.number === Number(match[2])) }] : [];
  });
  print({
    data: { viewer: { login: "alice" }, ...Object.fromEntries(asked.map(({ alias, pr }) => [alias, { pullRequest: pr ? graphqlPr(pr) : null }])) },
  });
} else {
  console.error("the demo has no GitHub");
  process.exitCode = 1;
}
