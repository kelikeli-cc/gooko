// `model_auth`: the owner's model sign-ins (src/model-auth). Actions: `list` (providers, the Pi link, a login in
// progress, sign-ins that stopped working), `start` / `status` / `answer` / `cancel` one login, `logout`, and
// `link_pi` / `unlink_pi`; `test` sends a model (Gooko's main one unless named) one small request.
import { clientError } from "../client-errors.ts";
import type { RawParams } from "../gooko/answers.ts";
import { makeParamHelpers } from "../gooko/helpers.ts";
import type { GookoRequestContext } from "../gooko/requests.ts";
import type { ClientContext } from "../protocol.ts";
import { settingsFor } from "../settings.ts";
import type { RpcResult } from "../shared/rpc-contracts.ts";
import { failingSignIns } from "./live.ts";
import { linkPiAuth, piLinkState, unlinkPiAuth } from "./pi-link.ts";
import { localizeModelTest, testModel } from "./test.ts";

export async function handleModelAuthRequest(
  ctx: GookoRequestContext,
  params: RawParams<"model_auth">,
  client: ClientContext,
): Promise<RpcResult<"model_auth">> {
  const { str, need } = makeParamHelpers(params);
  const auth = ctx.modelAuth;
  const action = need("action");
  const changes = action === "start" || action === "logout" || action === "link_pi" || action === "unlink_pi";
  if (changes && ctx.isDraining()) throw clientError("Gooko is restarting; try again in a moment", "Gooko 正在重启，请稍后再试");
  const listed = async () => ({ providers: await auth.providers(), piLink: piLinkState(ctx.home), failing: failingSignIns(ctx.home) });
  switch (action) {
    case "list": {
      await auth.repairLink();
      const login = auth.current(client.language);
      return { ...(await listed()), ...(login ? { login } : {}) };
    }
    case "start":
      return auth.start(need("provider"), need("method"), client.language);
    case "status":
      return auth.status(need("loginId"), client.language);
    case "answer": {
      const promptId = params.promptId;
      if (typeof promptId !== "number") throw clientError("Missing the question being answered", "缺少要回答的问题");
      return auth.answer(need("loginId"), promptId, typeof params.value === "string" ? params.value : "", client.language);
    }
    case "cancel":
      return auth.cancel(need("loginId"), client.language);
    case "logout":
      await auth.logout(need("provider"));
      return listed();
    case "test": {
      const settings = settingsFor(ctx.home, client.userId);
      const tested = await testModel(ctx.home, str("model") || settings.mainModel || settings.assistantModel || settings.model);
      // A first passing test is what a new install's greeting waits for.
      if (tested.ok) ctx.modelsReady();
      return localizeModelTest(tested, client.language);
    }
    case "link_pi":
    case "unlink_pi":
      await (action === "link_pi" ? linkPiAuth(ctx.home) : unlinkPiAuth(ctx.home));
      auth.linkChanged();
      return listed();
    default:
      throw clientError(`Unknown action: ${str("action")}`, `未知操作：${str("action")}`);
  }
}
