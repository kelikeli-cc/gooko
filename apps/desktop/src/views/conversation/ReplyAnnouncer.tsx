// Says to a screen reader what a sighted person sees happen in a conversation: the reply is done, or a question waits.
// Not the reply itself as it streams, which would be read over and over.
import * as stylex from "@stylexjs/stylex";
import { memo, useEffect, useRef, useState } from "react";
import { fieldStyles } from "@/components/ui/field.styles";
import { useT } from "../../i18n.ts";
import { type ReplyNews, type ReplyState, replyNews } from "./replyNews.ts";

export const ReplyAnnouncer = memo(function ReplyAnnouncer({ name, known, streaming, asking }: ReplyState & { name: string }) {
  const t = useT();
  const [news, setNews] = useState<ReplyNews>();
  const before = useRef<ReplyState>({ known, streaming, asking });
  useEffect(() => {
    const now = { known, streaming, asking };
    const next = replyNews(before.current, now);
    before.current = now;
    if (next) setNews(next);
  }, [known, streaming, asking]);
  return (
    <div role="status" {...stylex.props(fieldStyles.sr)}>
      {/* Empty while it works, so that the same words are said again next time. */}
      {news === "asked" ? t("chat.announceAsked", { name }) : news === "replied" ? t("chat.announceReplied", { name }) : ""}
    </div>
  );
});
