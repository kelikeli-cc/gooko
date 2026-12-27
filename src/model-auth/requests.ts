// The owner's model sign-ins (src/model-auth): the providers, the Pi link, a login in progress and the sign-ins that
// stopped working; one login from its start to its end. `models.test` sends a model (Gooko's main one unless named) one
// small request.

import { invalidParams } from "../client-errors.ts";
import type { Answers } from "../gooko/answers.ts";
import type { GookoRequestContext } from "../gooko/requests.ts";
import type { ClientContext, RequestMethod } from "../protocol.ts";
import { settingsFor } from "../settings.ts";
import { failingSignIns } from "./live.ts";
import { linkPiAuth, piLinkState, unlinkPiAuth } from "./pi-link.ts";
import { localizeModelTest, testModel } from "./test.ts";

type ModelAuthMethod = Extract<RequestMethod, `models.auth.${string}` | "models.test">;

export function modelAuthAnswers(ctx: GookoRequestContext, client: ClientContext): Pick<Answers<"settings">, ModelAuthMethod> {
  const auth = ctx.modelAuth;
  const listed = async () => ({ providers: await auth.providers(), piLink: piLinkState(ctx.home), failing: failingSignIns(ctx.home) });
  return {
    "models.test": async ({ str }) => {
      const settings = settingsFor(ctx.home, client.userId);
      const tested = await testModel(ctx.home, str("model") || settings.mainModel || settings.assistantModel || settings.model);
      // A first passing test is what a new install's greeting waits for.
      if (tested.ok) ctx.modelsReady();
      return localizeModelTest(tested, client.language);
    },
    "models.auth.list": async () => {
      await auth.repairLink();
      const login = auth.current(client.language);
      return { ...(await listed()), ...(login ? { login } : {}) };
    },
    "models.auth.start": ({ need }) => auth.start(need("provider"), need("method"), client.language),
    "models.auth.get": ({ need }) => auth.status(need("loginId"), client.language),
    "models.auth.answer": ({ need, params }) => {
      if (typeof params.promptId !== "number") throw invalidParams("promptId must be a number");
      return auth.answer(need("loginId"), params.promptId, typeof params.value === "string" ? params.value : "", client.language);
    },
    "models.auth.cancel": ({ need }) => auth.cancel(need("loginId"), client.language),
    "models.auth.logout": async ({ need }) => {
      await auth.logout(need("provider"));
      return listed();
    },
    "models.auth.linkPi": async () => {
      await linkPiAuth(ctx.home);
      auth.linkChanged();
      return listed();
    },
    "models.auth.unlinkPi": async () => {
      await unlinkPiAuth(ctx.home);
      auth.linkChanged();
      return listed();
    },
  };
}
