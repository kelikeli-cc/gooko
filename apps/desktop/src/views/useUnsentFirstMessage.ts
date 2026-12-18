import { useEffect, useRef } from "react";
import type { FileObject } from "../client.ts";
import { draftStore } from "../drafts.ts";

type UpdateText = (next: string | ((prev: string) => string), persist: boolean) => void;

export function unsentTextFallback(hasDraft: boolean, initialText?: string, initialFiles?: readonly FileObject[]): string | undefined {
  if (!hasDraft && !initialFiles?.length) return initialText;
}

export function useUnsentFirstMessage(
  draftKey: string | undefined,
  initialText: string | undefined,
  initialFiles: readonly FileObject[] | undefined,
  editingOrSending: boolean,
  updateText: UpdateText,
): void {
  const recovery = useRef<{ text: string; ids: readonly string[]; discard?: () => void } | undefined>(undefined);
  useEffect(() => {
    if (editingOrSending) return;
    const previous = recovery.current;
    if (draftKey && initialFiles?.length) {
      const text = initialText ?? "";
      const ids = initialFiles.map((item) => item.id);
      if (previous?.text === text && previous.ids.length === ids.length && previous.ids.every((id, i) => id === ids[i])) return;
      previous?.discard?.();
      const discard = draftStore.restoreUnsent(draftKey, text, initialFiles);
      recovery.current = { text, ids, discard };
      if (discard) updateText(draftStore.getText(draftKey), false);
      return;
    }
    if (previous) {
      previous.discard?.();
      recovery.current = undefined;
    }
  }, [draftKey, editingOrSending, initialFiles, initialText, updateText]);

  // An unsent first message fills an empty box; once it is gone (sent after all), the untouched copy goes too.
  const shown = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (initialFiles?.length) return;
    const hasDraft = draftKey ? draftStore.hasDraft(draftKey) : false;
    const fallback = unsentTextFallback(hasDraft, initialText, initialFiles);
    if (fallback) {
      updateText((value) => value || fallback, false);
      shown.current = fallback;
    } else if (!initialText && shown.current) {
      const was = shown.current;
      shown.current = undefined;
      if (!hasDraft) updateText((value) => (value === was ? "" : value), false);
    }
  }, [draftKey, initialFiles, initialText, updateText]);

  useEffect(
    () => () => {
      recovery.current?.discard?.();
      recovery.current = undefined;
    },
    [],
  );
}
