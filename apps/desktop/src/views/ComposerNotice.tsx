// A quiet line under the attachments for what the composer could not do (too many files, sending while one still uploads):
// it sits where the person is looking, instead of a toast across the window, and goes after a while. What is wrong with
// one file is said on that file (components/AttachmentChip.tsx).
import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useRef, useState } from "react";
import { colors } from "@/theme/tokens.stylex";

const SHOWN_MS = 6000;

export function useComposerNotice() {
  const [notice, setNotice] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const say = useCallback((text: string) => {
    clearTimeout(timer.current);
    setNotice(text);
    timer.current = setTimeout(() => setNotice(""), SHOWN_MS);
  }, []);
  return { notice, say };
}

export function ComposerNotice({ text }: { text: string }) {
  return (
    <div role="alert" {...stylex.props(styles.notice)}>
      {text}
    </div>
  );
}

const styles = stylex.create({
  notice: {
    paddingTop: 8,
    paddingInline: 16,
    color: colors.muted,
    fontSize: 12.5,
    lineHeight: "18px",
    overflowWrap: "anywhere",
  },
});
