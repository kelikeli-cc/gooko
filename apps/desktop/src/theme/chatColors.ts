// The colors of a conversation: its person's bubbles and the send button. A session keeps the neutral ones; Gooko's own
// chat has its navy; an assistant's are worked out from a hue (src/shared/assistant-color.ts), so they are values given
// at run time, not themes compiled in. Set on whatever holds the bubbles and the composer.
import * as stylex from "@stylexjs/stylex";
import type { AssistantTint } from "../../../../src/protocol.ts";
import { assistantTint, seedHue } from "../../../../src/shared/assistant-color.ts";
import { isMainId, parseAssistantConversationId } from "../../../../src/shared/conversation-ids.ts";
import { bubbleColors, darkBubbleMain, lightBubbleMain, sendColors } from "./tokens.stylex";

const styles = stylex.create({
  tint: (bubble: string, hover: string, border: string, send: string, onSend: string) => ({
    [bubbleColors.bg]: bubble,
    [bubbleColors.hover]: hover,
    [bubbleColors.border]: border,
    [sendColors.bg]: send,
    [sendColors.ink]: onSend,
  }),
});

export function tintStyle(tint: AssistantTint, isDark: boolean) {
  const { bubble, bubbleHover, send, onSend } = isDark ? tint.dark : tint.light;
  return styles.tint(bubble, bubbleHover, isDark ? `color-mix(in oklab, ${send} 14%, transparent)` : "transparent", send, onSend);
}

/** `tint`: the assistant's from the server; without it (an assistant since deleted, a server from before 0.3.6) one of its own. */
export function chatColors(conversationId: string, tint: AssistantTint | undefined, isDark: boolean) {
  if (isMainId(conversationId)) return isDark ? darkBubbleMain : lightBubbleMain;
  const assistant = parseAssistantConversationId(conversationId);
  return assistant && tintStyle(tint ?? assistantTint(seedHue(assistant)), isDark);
}
