// A coding session following its own pull request (src/sessions/pr-follow.ts). Nothing is followed on its own: a
// follow-up acts on GitHub in the person's name, so the agent asks once, right after it opened the PR, and turns it on
// only when they say yes. The question comes with the result of the command that opened the PR, the one moment it is
// needed, instead of in every prompt.

import { defineTool, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

type HostCall = <T>(ctx: ExtensionContext, method: string, payload: unknown) => Promise<T | undefined>;
type JsonWrap = (value: unknown) => { content: { type: "text"; text: string }[]; details: unknown };

const ONLY_WHEN_ASKED = "Only when your person asked you to watch or follow the PR, or said yes to your question; never on your own.";

export function createPrFollowTools(host: HostCall, json: JsonWrap) {
  return [
    defineTool({
      name: "follow_pr",
      label: "Follow pull request",
      // Acts for the person from now on: the model's own call, on their word.
      exposure: "model-only",
      description:
        "Have Gooko follow this session's open pull request: when CI fails, a review or comment arrives or a conflict appears, it wakes this session to fix and push, answer the threads and resolve them, in your person's name. " +
        `${ONLY_WHEN_ASKED} Pass pr, the address of the PR they said yes to (its branch may be checked out in another worktree of the session's repositories); without it every open PR of the session's own branches is followed. Returns the PR it follows and the limits, or that there is no open PR (then nothing is followed).`,
      parameters: Type.Object({
        pr: Type.Optional(Type.String({ description: "The pull request's address, such as https://github.com/acme/app/pull/7" })),
      }),
      async execute(_id, params, _signal, _onUpdate, ctx) {
        return json(await host(ctx, "follow_pr", params.pr ? { pr: params.pr } : {}));
      },
    }),
    defineTool({
      name: "unfollow_pr",
      label: "Stop following pull request",
      exposure: "model-only",
      description:
        "Stop Gooko following this session's pull request: no more wake-ups for its checks, reviews or conflicts. Use it when your person asks to stop. Pass pr, its address, to stop only that one of several; without it every PR of the session stops.",
      parameters: Type.Object({
        pr: Type.Optional(Type.String({ description: "The pull request's address, such as https://github.com/acme/app/pull/7" })),
      }),
      async execute(_id, params, _signal, _onUpdate, ctx) {
        // Given, even blank: a blank address stops nothing (only leaving it out stops every PR).
        return json(await host(ctx, "unfollow_pr", params.pr === undefined ? {} : { pr: params.pr }));
      },
    }),
  ];
}

/** `gh pr create` printed the new PR's address: the command that opened a pull request. */
const OPENED = /\bgh\s+pr\s+create\b/;
const PR_URL = /https:\/\/\S+\/pull\/\d+/;

/** Said with the result of the command that opened a PR, when its session does not follow it yet. */
export const ASK_TO_FOLLOW =
  "Gooko does not follow this pull request. Unless your person already said whether to, end this turn by asking them whether Gooko should follow it (wake you when CI fails, a review comes in or a conflict appears, to fix, push and answer the threads): " +
  'call wrap_up with two replies in their language, the recommended first, such as "Follow this PR" and "Not now". If they choose to follow, call follow_pr with pr set to the address above. Ask once for this PR, not after later pushes.';

/** Whether a finished bash call opened a pull request (its command ran `gh pr create` and printed the PR's address). */
export function openedPullRequest(input: unknown, content: unknown): boolean {
  const command = (input as { command?: unknown } | undefined)?.command;
  if (typeof command !== "string" || !OPENED.test(command)) return false;
  const text = Array.isArray(content) ? content.map((block) => (block?.type === "text" && typeof block.text === "string" ? block.text : "")).join("\n") : "";
  return PR_URL.test(text);
}

/** The address of the PR the command printed: `gh pr create` prints it last. */
const openedUrl = (content: unknown) => {
  const text = Array.isArray(content) ? content.map((block) => (block?.type === "text" && typeof block.text === "string" ? block.text : "")).join("\n") : "";
  return [...text.matchAll(new RegExp(PR_URL.source, "g"))].at(-1)?.[0];
};

/** Adds the question to the result of the command that opened a PR, unless the session follows that PR already. */
export function askToFollowAfterOpening(pi: ExtensionAPI, host: HostCall) {
  pi.on("tool_result", async (event, ctx) => {
    if (event.isError || event.toolName !== "bash" || !openedPullRequest(event.input, event.content)) return undefined;
    const state = await host<{ on?: boolean }>(ctx, "pr_follow_state", { pr: openedUrl(event.content) }).catch(() => undefined);
    if (!state || state.on === true) return undefined;
    return { content: [...event.content, { type: "text" as const, text: ASK_TO_FOLLOW }] };
  });
}
