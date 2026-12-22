// A coding session following its own pull request (src/sessions/pr-follow.ts). Nothing is followed on its own: a
// follow-up acts on GitHub in the person's name, so the agent asks once, after it opened the PR, and turns it on only
// when they say yes. The agent knows that it opened one; Gooko does not try to tell from what its commands printed.

import { defineTool, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

type HostCall = <T>(ctx: ExtensionContext, method: string, payload: unknown) => Promise<T | undefined>;
type JsonWrap = (value: unknown) => { content: { type: "text"; text: string }[]; details: unknown };

const WHEN =
  "Only when your person asked you to watch or follow the PR, or said yes to your question; never on your own. " +
  'The question: when you have opened a pull request and they have not said whether to follow it, end that turn by asking, through wrap_up with two replies in their language, the recommended first, such as "Follow this PR" and "Not now". Ask once per PR, not after later pushes.';

export function createPrFollowTools(host: HostCall, json: JsonWrap) {
  return [
    defineTool({
      name: "follow_pr",
      label: "Follow pull request",
      // Acts for the person from now on: the model's own call, on their word.
      exposure: "model-only",
      description:
        "Have Gooko follow this session's open pull request: when CI fails, a review or comment arrives or a conflict appears, it wakes this session to fix and push, answer the threads and resolve them, in your person's name. " +
        `${WHEN} Pass pr, the address of the PR they said yes to (its branch may be checked out in another worktree of the session's repositories); without it every open PR of the session's own branches is followed. Returns the PR it follows and the limits, or that there is no open PR (then nothing is followed).`,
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
