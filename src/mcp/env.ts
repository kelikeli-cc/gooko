import { conversationEnv, type GookoHome } from "../home.ts";
import { personGookoDir, personHome } from "../people.ts";
import { toolPath } from "../projects.ts";
import { withAutomation } from "../tools.ts";

/** What Pi runs a person's MCP servers with (`pi mcp …`): their Pi directory, and the PATH their conversations have. */
export async function mcpEnv(home: GookoHome, userId: string): Promise<NodeJS.ProcessEnv> {
  const own = personHome(home, userId);
  return { ...conversationEnv(own), PATH: withAutomation(await toolPath(personGookoDir(own, userId))) };
}
