export type ReplyState = {
  readonly streaming: boolean;
  /** A question to the person is open, above the composer. */
  readonly asking: boolean;
};

export type ReplyNews = "asked" | "replied" | "working";

/** What there is to say when a conversation goes from one state to the next. */
export function replyNews(before: ReplyState, now: ReplyState): ReplyNews | undefined {
  if (now.asking && !before.asking) return "asked";
  if (now.streaming && !before.streaming) return "working";
  // The turn that ends on a question has said so already.
  if (!now.streaming && before.streaming && !now.asking) return "replied";
  return undefined;
}
