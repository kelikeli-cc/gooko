// Gooko's tools about people (docs/multi-user.md): its own name and impression (D12), and messages to the Gooko of
// another person on this server (D15, only when there is one).
import { defineTool, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

type HostCall = <T>(ctx: ExtensionContext, method: string, payload: unknown) => Promise<T | undefined>;
type JsonWrap = (value: unknown) => { content: { type: "text"; text: string }[]; details: unknown };

/** Another person on this server and the name of their Gooko. */
interface Member {
  readonly name: string;
  readonly assistant: string;
}

/** `members`: the other people and their Gookos' names (GOOKO_MEMBERS, JSON), set by the server for Gooko. */
export function createPersonTools(host: HostCall, json: JsonWrap, members: string | undefined) {
  /** Your person may give you a name and an impression (docs/multi-user.md D12); the look is set_assistant_avatar's. */
  const setIdentity = defineTool({
    name: "set_identity",
    label: "Set your name and impression",
    description:
      "Save the name and impression your person chose for you. Give only what changes. The impression is your SOUL.md: who you are to them and how you speak, in Markdown. Your avatar is set_assistant_avatar's.",
    parameters: Type.Object({
      name: Type.Optional(Type.String({ description: "Your new name, up to 24 characters" })),
      soul: Type.Optional(Type.String({ description: "The whole new SOUL.md" })),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      return json(await host(ctx, "set_identity", params));
    },
  });

  const parseMembers = (raw: string | undefined): Member[] => {
    try {
      const value: unknown = JSON.parse(raw ?? "[]");
      if (!Array.isArray(value)) return [];
      return value.flatMap((m: { name?: unknown; assistant?: unknown }) =>
        m && typeof m.name === "string" && m.name ? [{ name: m.name, assistant: typeof m.assistant === "string" && m.assistant ? m.assistant : "Gooko" }] : [],
      );
    } catch {
      return [];
    }
  };

  /** Gooko to the Gooko of another person on this server (docs/multi-user.md D15). */
  const sendToMemberTool = (members: readonly Member[]) => {
    const names = members.map((m) => m.name).join(", ");
    const who = members.map((m) => `${m.name} (their Gooko is called ${m.assistant})`).join(", ");
    return defineTool({
      name: "send_to_member",
      label: "Message another person's Gooko",
      description: `Pass a message to the Gooko of another person who uses this server: ${who}. It arrives as a note in their Gooko's conversation, signed with your person's name and your name; their Gooko may answer the same way. Send only what your person asked you to pass on or clearly wants shared: never their private conversations, files, memory or secrets. Plain text only.`,
      parameters: Type.Object({
        member: Type.String({ description: `Who, by the person's name: ${names}` }),
        message: Type.String({ description: "The message, self-contained" }),
      }),
      async execute(_id, params, _signal, _onUpdate, ctx) {
        return json(await host(ctx, "send_to_member", params));
      },
    });
  };

  const others = parseMembers(members);
  return others.length > 0 ? [setIdentity, sendToMemberTool(others)] : [setIdentity];
}
