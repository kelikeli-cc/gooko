// Gives a real agent a command that compacts the way Gooko's long-term memory does (`/gooko-tidy` calls
// `ctx.compact()`, extensions/long-term-memory.ts), without the server bridge: test/e2e/compaction.test.ts.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { logToHost } from "../../extensions/host.ts";

export default function compactExtension(pi: ExtensionAPI): void {
  pi.registerCommand("e2e-compact", {
    description: "Compact now (E2E)",
    handler: async (args, ctx) => {
      ctx.compact({
        ...(args.trim() ? { customInstructions: args.trim() } : {}),
        onError: (error) => logToHost(`compaction-failed ${error.message}`),
      });
    },
  });
}
