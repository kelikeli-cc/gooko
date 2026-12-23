// How Gooko and the assistants change how they look (docs/multi-user.md D12): use a preset or a picture,
// and save it only after the person has seen it and said yes.
import { defineTool, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { THIS_MACHINE } from "../src/shared/machine.ts";

type HostCall = <T>(ctx: ExtensionContext, method: string, payload: unknown) => Promise<T | undefined>;
type JsonWrap = (value: unknown) => { content: { type: "text"; text: string }[]; details: unknown };

/** `isMain`: the person's own Gooko, which may also change its person's assistants' avatars. */
export function createAvatarTools(host: HostCall, json: JsonWrap, isMain: boolean) {
  const whose = isMain
    ? "yours or one of your person's assistants' (target: its id or name; leave it out for yours)"
    : "yours (an assistant changes only its own)";
  const setAvatar = defineTool({
    name: "set_assistant_avatar",
    label: "Set avatar",
    description: `Change an avatar: ${whose}. First show your person the picture in your reply and save it only after they say yes. Give exactly one of: preset or image_path.`,
    parameters: Type.Object({
      ...(isMain ? { target: Type.Optional(Type.String({ description: "The assistant's id or name; leave out for your own avatar" })) } : {}),
      preset: Type.Optional(
        Type.Union([Type.Literal("gooko"), Type.Literal("starlight"), Type.Literal("initials")], {
          description: "'gooko' (Gooko's own picture; only Gooko's), 'starlight' (pink frog), 'initials' (an assistant's name initials)",
        }),
      ),
      image_path: Type.Optional(
        Type.String({ description: `A PNG, JPEG, HEIC or WebP picture on ${THIS_MACHINE} (not SVG); cut to its middle square, at most 512 px` }),
      ),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      return json(await host(ctx, "set_assistant_avatar", params));
    },
  });

  return [setAvatar];
}
