// Model thinking-level helpers shared by settings pickers and in-process subagents.
// Mirrors Pi's `getSupportedThinkingLevels` (`@earendil-works/pi-ai` is omitted from the app bundle;
// `test/settings.test.ts` checks this copy against the pinned Pi version).

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];
/** What a conversation thinks with when nobody chose a level (Pi's own default). */
export const USUAL_THINKING_LEVEL = "medium" satisfies ThinkingLevel;

export function supportedThinkingLevels(model: {
  readonly reasoning?: boolean;
  readonly thinkingLevelMap?: Readonly<Record<string, string | null | undefined>>;
}): ThinkingLevel[] {
  if (!model.reasoning) return ["off"];
  return THINKING_LEVELS.filter((level) => {
    const mapped = model.thinkingLevelMap?.[level];
    if (mapped === null) return false;
    if (level === "xhigh" || level === "max") return mapped !== undefined;
    return true;
  });
}

/** What Pi makes of `level` for a model that takes only `levels`: the next one up, else down (Pi's `clampThinkingLevel`). */
export function nearestThinkingLevel(levels: readonly string[], level: string): string {
  if (levels.includes(level)) return level;
  const at = (THINKING_LEVELS as readonly string[]).indexOf(level);
  const near = at < 0 ? undefined : [...THINKING_LEVELS.slice(at), ...THINKING_LEVELS.slice(0, at).reverse()].find((l) => levels.includes(l));
  return near ?? levels[0] ?? "off";
}
