// The switches of an integration's tools. What is saved is how each reaches the model (`toolExposure` in Pi's
// mcp.json); off is `hidden`, and any other mode is on.
import type { McpExposure, McpServerConfig } from "../../client.ts";

type Exposures = Pick<McpServerConfig, "exposure" | "toolExposure">;

/** How a tool reaches the model, as Pi resolves it: its own name first, then the first pattern that fits, then the server's mode. */
export function toolExposureOf({ exposure, toolExposure = {} }: Exposures, tool: string): McpExposure {
  if (Object.hasOwn(toolExposure, tool)) return toolExposure[tool]!;
  const pattern = Object.keys(toolExposure).find((key) => {
    if (!key.includes("*")) return false;
    const parts = key.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"));
    return new RegExp(`^${parts.join(".*")}$`).test(tool);
  });
  return pattern === undefined ? exposure : toolExposure[pattern]!;
}

/** The server's `toolExposure` with `tools` turned on or off. One already so keeps the mode it has. */
export function withToolsOn(server: Exposures, tools: readonly string[], on: boolean): Record<string, McpExposure> {
  const next: Record<string, McpExposure> = { ...server.toolExposure };
  for (const tool of tools) {
    if ((toolExposureOf({ ...server, toolExposure: next }, tool) !== "hidden") === on) continue;
    if (!on) {
      next[tool] = "hidden";
      continue;
    }
    delete next[tool];
    // The server, or a pattern, hides it still: named on its own.
    if (toolExposureOf({ ...server, toolExposure: next }, tool) === "hidden") next[tool] = server.exposure === "hidden" ? "codemode" : server.exposure;
  }
  return next;
}
