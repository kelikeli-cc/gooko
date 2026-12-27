// Settings as each person has them (docs/multi-user.md §0): the instance's are the owner's to change and everyone's to
// read; on top, everyone has their own profile and model defaults.

import { join } from "node:path";
import { saveUserContext } from "../assistant.ts";
import { type ClientLanguage, clientError, invalidParams } from "../client-errors.ts";
import { proxyFor, withoutPassword } from "../home.ts";
import { handleModelAuthRequest } from "../model-auth/requests.ts";
import { mainOf } from "../people.ts";
import { validateBranchPrefix } from "../projects.ts";
import type { ClientContext } from "../protocol.ts";
import { checkProxy } from "../proxy-check.ts";
import type { PushService } from "../push/service.ts";
import { runningRelease } from "../release.ts";
import { saveReplyLanguage } from "../reply-language.ts";
import {
  assistantUses,
  HOST_SWITCHES,
  hostSwitchPatch,
  listenAddress,
  loadPersonSettings,
  loadSettings,
  mainUses,
  networkOpening,
  normalizeClockHHMM,
  offeredModel,
  onlyOnItsMachine,
  PERSONAL_MODEL_KEYS,
  parseAutomationControl,
  proxyUrl,
  type Settings,
  savePersonSettings,
  saveSettings,
  settingsFor,
  THINKING_LEVELS,
} from "../settings.ts";
import { diagnostics, doctorChecks, optionalTools } from "../setup/doctor.ts";
import { dismissOnboarding, readOnboarding } from "../setup/onboarding.ts";
import { setupStatus, skipStep } from "../setup/status.ts";
import type { DeviceInfo } from "../shared/rpc-results.ts";
import type { Store } from "../store.ts";
import type { Answers, RawParams, RequestCall } from "./answers.ts";
import { makeParamHelpers } from "./helpers.ts";
import type { GookoRequestContext } from "./requests.ts";

export const invalidProxy = () =>
  clientError(
    "Enter the proxy as http://host:port or https://host:port without a username or password (for an authenticated proxy, set the GOOKO_HTTP_PROXY environment variable on the computer running Gooko)",
    "代理地址请填写 http://地址:端口 或 https://地址:端口，不要包含用户名和密码（需要认证的代理请在运行 Gooko 的电脑上通过环境变量 GOOKO_HTTP_PROXY 设置）",
  );

/** What Settings shows a person: the settings as they get them, their usage (the owner: everyone's), their devices. */
export function settingsSnapshot(
  home: GookoRequestContext["home"],
  store: Store,
  userId: string,
  extra: { devices: readonly DeviceInfo[]; push?: PushService },
) {
  const owner = store.accounts.user(userId)?.role === "owner";
  const own = loadPersonSettings(home, userId);
  const proxy = proxyFor(home);
  const pushConfig = extra.push?.configView(owner);
  const effectiveSettings = settingsFor(home, userId);
  const visibleSettings = owner ? effectiveSettings : { ...effectiveSettings, push: undefined };
  return {
    settings: visibleSettings,
    // The proxy's address (never a password in it) and where it comes from: env, settings, direct or unset.
    ...(proxy.url ? { httpProxy: withoutPassword(proxy.url) } : {}),
    httpProxySource: proxy.source,
    // `settings.listenOnNetwork` comes from GOOKO_BIND (env, and Settings cannot change it) or the owner's setting.
    listenOnNetworkSource: listenAddress(home).source,
    ownDefaults: own.defaults,
    routinesPaused: own.routinesPaused,
    quietHours: own.quietHours,
    aiTimeSensitive: own.aiTimeSensitive,
    autoFollowPrs: own.autoFollowPrs,
    // The language they named for replies; absent: the one they write in.
    ...(own.replyLanguage ? { replyLanguage: own.replyLanguage } : {}),
    push: own.push,
    ...(pushConfig ? { pushConfig } : {}),
    usage: store.usageToday(owner ? undefined : userId),
    usageHistory: store.usageRecent(7, owner ? undefined : userId),
    ...(owner
      ? {
          people: store.accounts
            .listUsers()
            .filter((u) => u.status !== "disabled")
            .map((u) => ({
              id: u.id,
              name: u.name,
              role: u.role,
              ...store.usageToday(u.id),
              recent: store.usageRecent(7, u.id).reduce((sum, d) => ({ tokens: sum.tokens + d.tokens, cost: sum.cost + d.cost }), { tokens: 0, cost: 0 }),
            })),
        }
      : {}),
    devices: extra.devices,
  };
}

/**
 * Saves what the caller may change (access.ts lets a member through with their profile and model defaults only). The
 * conversations that follow a default move with it, for everyone whose defaults changed.
 */
export async function saveSettingsRequest(ctx: GookoRequestContext, params: RawParams<"save_settings">, client: ClientContext): Promise<void> {
  const { typed, str, strings } = makeParamHelpers(params);
  const owner = client.role === "owner";
  const patch: Record<string, unknown> = {};
  for (const name of ["branchPrefix", "worktreeRoot", ...PERSONAL_MODEL_KEYS] as const) if (str(name) !== undefined) patch[name] = str(name);
  if (typeof patch.branchPrefix === "string") patch.branchPrefix = validateBranchPrefix(patch.branchPrefix);
  for (const key of ["thinkingLevel", "mainThinkingLevel", "assistantThinkingLevel"] as const) {
    const thinking = str(key);
    if (thinking === undefined || thinking === "" || (key === "assistantThinkingLevel" && thinking === "default")) continue;
    if (!(THINKING_LEVELS as readonly string[]).includes(thinking))
      throw clientError(`Invalid thinking level: ${thinking}`, `无效的思考深度：${thinking}`, "invalid_params");
  }
  // The two defaults are independent: changing the sessions' one first pins the assistants' to what they used.
  const current = settingsFor(ctx.home, client.userId);
  if (patch.model && current.assistantModel === undefined && patch.assistantModel === undefined) patch.assistantModel = current.model;
  if (patch.thinkingLevel !== undefined && current.assistantThinkingLevel === undefined && patch.assistantThinkingLevel === undefined) {
    patch.assistantThinkingLevel = current.thinkingLevel ?? "default";
  }
  const chosen = [str("model"), str("mainModel"), str("assistantModel")].filter((m): m is string => Boolean(m));
  for (const m of chosen) if (!/^[^/\s]+\/\S+$/.test(m)) throw clientError(`Use the format provider/model: ${m}`, `模型格式应为 provider/model：${m}`);
  // A member picks from the owner's list.
  for (const m of owner ? [] : chosen)
    if (!offeredModel(loadSettings(ctx.home), m)) throw clientError(`This model is not in the list: ${m}`, `这个模型不在可选列表里：${m}`);
  if (chosen.length) await knownModels(ctx, chosen);
  const models = strings("models");
  if (models) {
    const bad = models.filter((m) => !/^[^/\s]+\/\S+$/.test(m));
    if (bad.length) throw clientError(`Use the format provider/model: ${bad.join(", ")}`, `模型格式应为 provider/model：${bad.join("、")}`);
    patch.models = models;
  }
  const browseRoots = strings("browseRoots");
  if (browseRoots) patch.browseRoots = [...new Set(browseRoots.map((r) => r.trim()).filter(Boolean))];
  const publicUrls = strings("publicUrls");
  if (publicUrls) patch.publicUrls = publicUrls;
  // The proxy: "" is a direct connection. Not while GOOKO_HTTP_PROXY decides it.
  const proxy = str("httpProxy");
  if (proxy !== undefined) {
    if (ctx.home.httpProxy) {
      throw clientError(
        "The proxy is set by the GOOKO_HTTP_PROXY environment variable. Change it on the computer running Gooko.",
        "代理由环境变量 GOOKO_HTTP_PROXY 指定，请在运行 Gooko 的电脑上修改",
      );
    }
    const url = proxy.trim() ? proxyUrl(proxy) : null;
    if (url === undefined) throw invalidProxy();
    patch.httpProxy = url;
  }
  // Whether the server's own requests take the proxy too; the owner's to choose also while GOOKO_HTTP_PROXY decides
  // the address.
  const scope = str("httpProxyScope");
  if (scope !== undefined) {
    if (scope !== "all" && scope !== "conversations") throw invalidParams("httpProxyScope must be all or conversations");
    patch.httpProxyScope = scope;
  }
  // The network or this machine alone (the server applies it before it answers). Not while GOOKO_BIND decides it, and
  // no wider than `networkOpening` lets it.
  const listenOnNetwork = typed("listenOnNetwork", "boolean");
  if (listenOnNetwork !== undefined) {
    if (listenAddress(ctx.home).source === "env") {
      throw clientError(
        "Where the server listens is set by the GOOKO_BIND environment variable. Change it on the computer running Gooko.",
        "监听地址由环境变量 GOOKO_BIND 指定，请在运行 Gooko 的电脑上修改",
      );
    }
    const opening = listenOnNetwork ? networkOpening(ctx.home) : { listenOnNetwork };
    if (!opening) throw onlyOnItsMachine();
    Object.assign(patch, opening);
  }
  // The memory switches and the settle check, `{ enabled }` each: the owner's, as each one's model and thinking (left as
  // they are here).
  for (const key of HOST_SWITCHES) {
    const raw = typed(key, "object") as Record<string, unknown> | undefined;
    if (raw === undefined) continue;
    if (!owner) throw clientError("Only the admin can change this setting", "只有管理员可以修改这项设置", "forbidden");
    if (typeof raw.enabled !== "boolean" || Object.keys(raw).some((k) => k !== "enabled")) {
      throw clientError(`${key} takes only { enabled: true or false }`, `${key} 只能设置 { enabled: true 或 false }`);
    }
    patch[key] = hostSwitchPatch(ctx.home, key, raw.enabled);
  }
  // The language this person's conversations answer in; "" or null: the one they write in again.
  if (params.replyLanguage === null) saveReplyLanguage(ctx.home, client.userId, "");
  else {
    const replyLanguage = str("replyLanguage");
    if (replyLanguage !== undefined) saveReplyLanguage(ctx.home, client.userId, replyLanguage);
  }
  const userContext = str("userContext");
  if (userContext !== undefined) saveUserContext(ctx.home, client.userId, userContext);
  const routinesPaused = typed("routinesPaused", "boolean");
  if (routinesPaused !== undefined) savePersonSettings(ctx.home, client.userId, { routinesPaused });
  const quietRaw = typed("quietHours", "object") as { enabled?: unknown; start?: unknown; end?: unknown } | undefined;
  if (quietRaw !== undefined) {
    const curQuiet = loadPersonSettings(ctx.home, client.userId).quietHours;
    if (quietRaw.enabled !== undefined && typeof quietRaw.enabled !== "boolean") throw invalidParams("quietHours.enabled must be a boolean");
    const start = quietRaw.start === undefined ? curQuiet.start : normalizeClockHHMM(quietRaw.start);
    const end = quietRaw.end === undefined ? curQuiet.end : normalizeClockHHMM(quietRaw.end);
    if (!start || !end) throw clientError("Quiet hours must be HH:MM (24-hour)", "免打扰时间需为 HH:MM（24 小时制）");
    savePersonSettings(ctx.home, client.userId, {
      quietHours: { enabled: quietRaw.enabled ?? curQuiet.enabled, start, end },
    });
  }
  const aiTimeSensitive = typed("aiTimeSensitive", "boolean");
  if (aiTimeSensitive !== undefined) savePersonSettings(ctx.home, client.userId, { aiTimeSensitive });
  const autoFollowPrs = typed("autoFollowPrs", "boolean");
  if (autoFollowPrs !== undefined) savePersonSettings(ctx.home, client.userId, { autoFollowPrs });
  const pushRaw = typed("push", "object") as { enabled?: unknown; alwaysPushToPhone?: unknown; sessionAskUser?: unknown } | undefined;
  if (pushRaw !== undefined) {
    const curPush = loadPersonSettings(ctx.home, client.userId).push;
    if (pushRaw.enabled !== undefined && typeof pushRaw.enabled !== "boolean") throw invalidParams("push.enabled must be a boolean");
    if (pushRaw.alwaysPushToPhone !== undefined && typeof pushRaw.alwaysPushToPhone !== "boolean") {
      throw invalidParams("push.alwaysPushToPhone must be a boolean");
    }
    if (pushRaw.sessionAskUser !== undefined && typeof pushRaw.sessionAskUser !== "boolean") {
      throw invalidParams("push.sessionAskUser must be a boolean");
    }
    savePersonSettings(ctx.home, client.userId, {
      push: {
        enabled: pushRaw.enabled ?? curPush.enabled,
        alwaysPushToPhone: pushRaw.alwaysPushToPhone ?? curPush.alwaysPushToPhone,
        sessionAskUser: pushRaw.sessionAskUser ?? curPush.sessionAskUser,
      },
    });
  }
  if (Object.keys(patch).length === 0) return;

  const people = ctx.store.accounts.listUsers().filter((u) => u.status !== "disabled");
  const before = new Map(people.map((u) => [u.id, settingsFor(ctx.home, u.id)]));
  if (owner) {
    const proxyBefore = proxyFor(ctx.home).url;
    saveSettings(ctx.home, patch);
    // A Pi child keeps the environment it started with: renew every conversation, each between its turns. (The proxy's
    // scope is not in it: that is read where the server sends something itself.)
    if (proxyFor(ctx.home).url !== proxyBefore) for (const row of ctx.store.listConversations()) void ctx.host.recycle(row.id).catch(() => undefined);
  } else {
    // A member's own defaults; an empty one follows the instance's again.
    const defaults: Record<string, string> = { ...loadPersonSettings(ctx.home, client.userId).defaults };
    for (const key of PERSONAL_MODEL_KEYS) {
      const value = patch[key];
      if (value === "") delete defaults[key];
      else if (typeof value === "string") defaults[key] = value;
    }
    savePersonSettings(ctx.home, client.userId, { defaults });
  }
  await followDefaults(
    ctx,
    people.map((u) => [u.id, before.get(u.id)!, settingsFor(ctx.home, u.id)] as const),
  );
  // Only what can bring a model within reach: each time may cost a test.
  if ([...PERSONAL_MODEL_KEYS, "httpProxy", "httpProxyScope"].some((key) => key in patch)) ctx.modelsReady();
}

/** One model for tasks and assistants on the whole install, the conversations that follow the default included. */
export async function saveDefaultModel(ctx: DefaultsContext & Pick<GookoRequestContext, "home">, model: string): Promise<void> {
  const people = ctx.store.accounts.listUsers().filter((u) => u.status !== "disabled");
  const before = people.map((u) => [u.id, settingsFor(ctx.home, u.id)] as const);
  saveSettings(ctx.home, { model, assistantModel: model, mainModel: "" });
  await followDefaults(
    ctx,
    before.map(([id, was]) => [id, was, settingsFor(ctx.home, id)] as const),
  );
}

type DefaultsContext = Pick<GookoRequestContext, "host" | "store" | "assistants">;

/** Moves Gooko and the assistants to their person's new defaults, where what they run on changed with them. */
async function followDefaults(ctx: DefaultsContext, changes: readonly (readonly [string, Settings, Settings])[]): Promise<void> {
  const follow = async (id: string, was: ReturnType<typeof assistantUses>, now: ReturnType<typeof assistantUses>) => {
    const thinking = now.thinking === was.thinking ? undefined : now.thinking;
    // Only the model is another one: it keeps the level it has, which may have been picked in the conversation.
    if (now.model !== was.model || thinking) await ctx.host.setModel(id, now.model, thinking).catch(() => undefined);
  };
  for (const [userId, was, now] of changes) {
    await follow(mainOf(userId), mainUses(was), mainUses(now));
    for (const a of ctx.assistants().filter((a) => a.userId === userId)) await follow(a.conversationId, assistantUses(was, a), assistantUses(now, a));
  }
}

const setupState = (ctx: GookoRequestContext, language?: ClientLanguage) =>
  setupStatus({ home: ctx.home, store: ctx.store, providers: () => ctx.modelAuth.providers(), firstModel: (l) => ctx.firstModel.view(l), language });

async function knownModels(ctx: Pick<GookoRequestContext, "host">, models: readonly string[]): Promise<void> {
  const known = await ctx.host.availableModels();
  for (const m of models)
    if (!known.some((k) => `${k.provider}/${k.id}` === m)) throw clientError(`Model not found: ${m}`, `找不到这个模型：${m}`, "not_found");
}

const onboardingDeps = (ctx: GookoRequestContext) => ({ home: ctx.home, store: ctx.store, taskCount: (userId: string) => ctx.tasks.list(userId).length });

/** Settings, the first-run checks, model sign-ins, and the managed browser and computer control. */
export function settingsAnswers(ctx: GookoRequestContext, { params, client }: RequestCall): Answers<"settings"> {
  return {
    get_settings: () => ctx.settingsSnapshot(client.userId),
    save_settings: async ({ params }) => {
      await saveSettingsRequest(ctx, params, client);
      return ctx.settingsSnapshot(client.userId);
    },
    get_automation_status: () => ctx.automationStatus(),
    check_proxy: async ({ str }) => {
      // A candidate address before it is saved ("" checks a direct connection), else what conversations use now; the
      // same for its scope (the server reaches GitHub without the proxy when that is for conversations only).
      const candidate = str("httpProxy");
      const proxy = candidate === undefined ? proxyFor(ctx.home).url : candidate.trim() ? proxyUrl(candidate) : undefined;
      if (candidate?.trim() && !proxy) throw invalidProxy();
      const scope = str("httpProxyScope") ?? loadSettings(ctx.home).httpProxyScope;
      return { results: await checkProxy(proxy, scope === "all" ? "all" : "conversations") };
    },
    model_auth: () => handleModelAuthRequest(ctx, params, client),
    setup_status: () => setupState(ctx, client.language),
    setup_skip: ({ need, params }) => {
      skipStep(ctx.store, need("step"), params.skip !== false);
      // Left for later with an account already there: nobody is asked which model any more.
      if (params.step === "model" && params.skip !== false) ctx.modelsReady();
      return setupState(ctx, client.language);
    },
    setup_model: async ({ str }) => {
      const model = str("model");
      if (model) await knownModels(ctx, [model]);
      ctx.firstModel.choose(model);
      return setupState(ctx, client.language);
    },
    onboarding_status: () => readOnboarding(onboardingDeps(ctx), client.userId),
    dismiss_onboarding: () => dismissOnboarding(onboardingDeps(ctx), client.userId),
    setup_doctor: async ({ bool }) => {
      // The server's own view (its PATH, its environment); `export`: the diagnostics file's text too.
      const status = await setupState(ctx);
      const live = { running: true, detail: `pid ${process.pid}`, release: runningRelease().id };
      const tools = await optionalTools();
      const checks = doctorChecks({ home: ctx.home, status, live, language: client.language, tools });
      // The file is for whoever helps, in English.
      const shared = () => diagnostics({ home: ctx.home, status, live, checks: doctorChecks({ home: ctx.home, status, live, tools }) });
      return { checks, ...(bool("export") ? { diagnostics: shared() } : {}) };
    },
    save_automation_settings: ({ params }) => {
      const current = loadSettings(ctx.home);
      const patch: Record<string, unknown> = {};
      if (params.browserControl !== undefined) patch.browserControl = parseAutomationControl(params.browserControl, current.browserControl);
      if (params.computerControl !== undefined) patch.computerControl = parseAutomationControl(params.computerControl, current.computerControl);
      if (params.keepAwake !== undefined) {
        if (params.keepAwake !== "off" && params.keepAwake !== "running" && params.keepAwake !== "always") {
          throw invalidParams("keepAwake must be off, running, or always");
        }
        patch.keepAwake = params.keepAwake;
        ctx.keepAwake.setMode(params.keepAwake);
      }
      if (Object.keys(patch).length > 0) {
        saveSettings(ctx.home, patch);
        // Recycle idle children when browser/computer scopes change so their next turn reloads the matching tool list.
        if (patch.browserControl !== undefined || patch.computerControl !== undefined) {
          for (const conv of ctx.host.list()) {
            if (!conv.running) void ctx.host.recycle(conv.id).catch(() => undefined);
          }
        }
      }
      return ctx.automationStatus();
    },
    browser_open_login: async () => {
      await ctx.browser.openForLogin(join(ctx.home.root, "scratch", "browser-login"));
      return ctx.automationStatus();
    },
    browser_stop: async () => {
      await ctx.browser.stop();
      return ctx.automationStatus();
    },
    computer_install: () => {
      ctx.computer.install();
      return ctx.automationStatus();
    },
    computer_grant: () => {
      ctx.computer.grant();
      return ctx.automationStatus();
    },
  };
}
