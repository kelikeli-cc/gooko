// Model thinking-level helpers shared by settings pickers and in-process subagents.
// Mirrors Pi's `getSupportedThinkingLevels` (`@earendil-works/pi-ai` is omitted from the app bundle;
// `test/settings.test.ts` checks this copy against the pinned Pi version).

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export function supportedThinkingLevels(model: {
  readonly reasoning?: boolean;
  readonly thinkingLevelMap?: Readonly<Record<string, string | null>>;
}): ThinkingLevel[] {
  if (!model.reasoning) return ["off"];
  return THINKING_LEVELS.filter((level) => {
    const mapped = model.thinkingLevelMap?.[level];
    if (mapped === null) return false;
    if (level === "xhigh" || level === "max") return mapped !== undefined;
    return true;
  });
}
