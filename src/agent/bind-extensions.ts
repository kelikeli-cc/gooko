// What Pi's extensions may ask of a session and do to it (`pi.*` and `ctx.*` in an extension).
import type { ImageContent } from "@earendil-works/pi-ai";
import { type ExtensionActions, type ExtensionContextActions, ExtensionRunner, ModelRegistry, type SessionManager } from "@earendil-works/pi-coding-agent";
import { type Core, type CustomMessage, messageOf } from "./core.ts";
import type { Loadout } from "./loadout.ts";

type SendOptions = Parameters<ExtensionActions["sendMessage"]>[1];

export interface ExtensionHost
  extends Pick<
    ExtensionContextActions,
    "isIdle" | "getSignal" | "hasPendingMessages" | "getContextUsage" | "getSystemPrompt" | "getSystemPromptOptions" | "executeTool" | "abort" | "compact"
  > {
  readonly loadout: () => Loadout;
  readonly setModel: (model: Parameters<ExtensionActions["setModel"]>[0]) => Promise<void>;
  readonly setThinkingLevel: ExtensionActions["setThinkingLevel"];
  readonly note: (message: CustomMessage, options: SendOptions) => Promise<void>;
  readonly say: (text: string, images: ImageContent[], mode: "steer" | "followUp" | undefined, expand: boolean) => Promise<void>;
}

export function bindExtensions(core: Core, cwd: string, host: ExtensionHost): ExtensionRunner {
  const { models, settings, transcript } = core;
  const { extensions, runtime } = core.resources.getExtensions();
  const runner = new ExtensionRunner(extensions, runtime, cwd, asSessionManager(transcript), new ModelRegistry(models));
  const failed = (event: string) => (error: unknown) => runner.emitError({ extensionPath: "<runtime>", event, error: messageOf(error) });
  const providersChanged = () => {
    if (core.model) core.model = models.getModel(core.model.provider, core.model.id) ?? core.model;
  };
  runner.bindCore(
    {
      sendMessage: (message, options) =>
        void host.note({ role: "custom", timestamp: Date.now(), ...message, content: message.content ?? [] }, options).catch(failed("send_message")),
      sendUserMessage: (content, options) => {
        const parts = typeof content === "string" ? [{ type: "text" as const, text: content }] : content;
        const text = parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
        const images = parts.filter((part) => part.type === "image");
        void host.say(text, images, options?.deliverAs, options?.expandPromptTemplates ?? false).catch(failed("send_user_message"));
      },
      appendEntry: (customType, data) => core.write({ type: "custom", customType, ...(data === undefined ? {} : { data }) }),
      appendUsage: ({ kind, provider, model, usage, note }) =>
        core.write({ type: "usage", kind, provider, model, usage, ...(note === undefined ? {} : { note }) }),
      setSessionName: (name) => core.write({ type: "session_info", name: name.trim() }),
      getSessionName: () => transcript.getSessionName(),
      setLabel: (targetId, label) => core.write({ type: "label", targetId, label }),
      getActiveTools: () => host.loadout().activeNames,
      getAllTools: () => host.loadout().infos,
      getSettings: () => settings.getSettings(),
      setActiveTools: (names) => host.loadout().setActive(names),
      refreshTools: () => host.loadout().refresh(),
      getCommands: () => commands(core),
      setModel: async (model) => {
        if (!models.hasConfiguredAuth(model.provider)) return false;
        await host.setModel(model);
        return true;
      },
      getThinkingLevel: () => core.thinkingLevel,
      setThinkingLevel: host.setThinkingLevel,
    },
    {
      ...host,
      getModel: () => core.model,
      getScopedModels: () => [],
      isProjectTrusted: () => settings.isProjectTrusted(),
      shutdown: () => {},
      getCallableTools: () => host.loadout().callable(),
    },
    {
      registerProvider: (name, config) => {
        models.registerProvider(name, config);
        providersChanged();
      },
      registerNativeProvider: (provider) => {
        models.registerNativeProvider(provider);
        providersChanged();
      },
      unregisterProvider: (name) => {
        models.unregisterProvider(name);
        providersChanged();
      },
    },
  );
  return runner;
}

/** Extensions read a session through Pi's class; the transcript has every method of it that reads. */
function asSessionManager(transcript: Core["transcript"]): SessionManager {
  const reader: Partial<Record<keyof SessionManager, unknown>> = transcript;
  return reader as SessionManager;
}

/** What a message may start with: `/name` of an extension's command, a prompt template or a skill. */
function commands({ runner, resources }: Core): ReturnType<ExtensionActions["getCommands"]> {
  return [
    ...runner
      .getRegisteredCommands()
      .map(({ invocationName, description, sourceInfo }) => ({ name: invocationName, description, source: "extension" as const, sourceInfo })),
    ...resources.getPrompts().prompts.map(({ name, description, sourceInfo }) => ({ name, description, source: "prompt" as const, sourceInfo })),
    ...resources.getSkills().skills.map(({ name, description, sourceInfo }) => ({ name: `skill:${name}`, description, source: "skill" as const, sourceInfo })),
  ] as ReturnType<ExtensionActions["getCommands"]>;
}

/** Whether it was the name of an extension's command, which has been carried out then. */
export async function runCommand(runner: ExtensionRunner, text: string): Promise<boolean> {
  const [, name, args = ""] = /^\/([^ ]*)(?: ([\s\S]*))?$/.exec(text) ?? [];
  const command = name ? runner.getCommand(name) : undefined;
  if (!command) return false;
  try {
    await command.handler(args, runner.createCommandContext());
  } catch (error) {
    runner.emitError({ extensionPath: `command:${name}`, event: "command", error: messageOf(error) });
  }
  return true;
}
