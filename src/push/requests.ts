// What the apps ask about notifications on a phone: registering its token, and a test.

import { clientError } from "../client-errors.ts";
import type { Answers, RequestCall } from "../gooko/answers.ts";
import {} from "../gooko/helpers.ts";
import type { GookoRequestContext } from "../gooko/requests.ts";

export function pushAnswers(ctx: GookoRequestContext, { client }: RequestCall): Answers<"push"> {
  return {
    register_push: ({ str, need, params }) => {
      const mode = str("mode");
      if (mode !== "direct" && mode !== "relay") throw clientError("Invalid push mode", "无效的推送模式", "invalid_params");
      const environment = str("environment");
      const keyVersion = typeof params.keyVersion === "number" ? params.keyVersion : 1;
      const status = ctx.push.register(client.deviceId, client.userId, {
        mode,
        ...(environment === "production" || environment === "sandbox" ? { environment } : {}),
        ...(str("token") !== undefined ? { token: str("token") } : {}),
        ...(str("topic") !== undefined ? { topic: str("topic") } : {}),
        ...(str("relayUrl") !== undefined ? { relayUrl: str("relayUrl") } : {}),
        ...(str("relayToken") !== undefined ? { relayToken: str("relayToken") } : {}),
        pushKeyBase64: need("pushKeyBase64"),
        keyVersion,
      });
      return { push: status };
    },
    test_push: async ({ str }) => {
      const targetDevice = str("deviceId");
      return await ctx.push.sendTest(client.userId, targetDevice || undefined);
    },
  };
}
