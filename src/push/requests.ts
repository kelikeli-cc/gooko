// What the apps ask about notifications on a phone: registering its token, and the owner's APNs settings and test.

import { clientError } from "../client-errors.ts";
import { makeParamHelpers, unknownRequest } from "../gooko/helpers.ts";
import type { GookoRequestContext, RequestCall } from "../gooko/requests.ts";
import type { MethodsIn } from "../shared/methods.ts";

export async function handlePushRequest(ctx: GookoRequestContext, method: MethodsIn<"push">, { params, client }: RequestCall): Promise<unknown> {
  const { str, need } = makeParamHelpers(params);
  switch (method) {
    case "register_push": {
      const mode = str("mode");
      if (mode !== "direct" && mode !== "relay") throw clientError("Invalid push mode", "无效的推送模式");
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
    }
    case "unregister_push": {
      ctx.push.unregister(client.deviceId);
      return { ok: true };
    }
    case "save_push_config": {
      const p8 = str("privateKeyPem");
      const config = ctx.push.configureDirectApns({
        keyId: need("keyId"),
        teamId: need("teamId"),
        defaultTopic: need("defaultTopic"),
        ...(p8?.trim() ? { privateKeyPem: p8 } : {}),
      });
      return { pushConfig: config };
    }
    case "test_push": {
      const targetDevice = str("deviceId");
      return await ctx.push.sendTest(client.userId, targetDevice || undefined);
    }
    default:
      return unknownRequest(method);
  }
}
