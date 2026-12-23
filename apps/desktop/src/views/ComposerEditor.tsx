// The composer's writing area: Tiptap (ProseMirror, like Codex's composer) with lists only. `- ` and `1. ` at the start
// of a line become a list; Enter still sends, Shift+Enter starts the next item (or ends the list on an empty one), Tab
// nests. Its value is plain text (composerMarkdown.ts), so drafts, the queue and sending stay text.
import * as stylex from "@stylexjs/stylex";
import type { Editor, JSONContent } from "@tiptap/core";
import { Document } from "@tiptap/extension-document";
import { BulletList, ListItem, ListKeymap, OrderedList } from "@tiptap/extension-list";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Text } from "@tiptap/extension-text";
import { UndoRedo } from "@tiptap/extensions";
import { Slice } from "@tiptap/pm/model";
import type { Selection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { EditorContent, useEditor } from "@tiptap/react";
import { type RefObject, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { colors } from "@/theme/tokens.stylex";
import { docToText, textToDoc } from "../composerMarkdown.ts";

export interface ComposerEditorHandle {
  /** Focuses the box, the caret at the end when `end`. */
  focus(end?: boolean): void;
  focused(): boolean;
  /** Puts text in where the caret is, as a paste would. */
  insertText(text: string): void;
}

export interface ComposerEditorProps {
  ref?: RefObject<ComposerEditorHandle | null>;
  value: string;
  onChange: (value: string) => void;
  /** Enter without Shift: send (the modifiers pick how). */
  onEnter: (modifiers: { readonly steer: boolean }) => void;
  /** ArrowUp: true when it was used (the caret stays). */
  onArrowUp?: () => boolean;
  /** Files pasted in (screenshots, copied files); text is pasted as text. */
  onPasteFiles?: (files: File[]) => void;
  /** Text about to be pasted: true when it was taken some other way (a long one as a file). */
  onPasteText?: (text: string) => boolean;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
}

const styles = stylex.create({
  root: {
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    overflowY: "auto",
    scrollbarWidth: "thin",
    caretColor: colors.ink,
  },
  paragraph: {
    margin: 0,
  },
  bullets: {
    marginBlock: 0,
    paddingInlineStart: 20,
  },
  numbers: {
    marginBlock: 0,
    paddingInlineStart: 24,
  },
  item: {
    marginBlock: 0,
  },
});

const node = (style: stylex.StyleXStyles) => ({ HTMLAttributes: { class: stylex.props(style).className ?? "" } });
const toJSON = (text: string) => textToDoc(text) as JSONContent;
const EDITOR_EXTENSIONS = [
  Document,
  Paragraph.configure(node(styles.paragraph)),
  Text,
  BulletList.configure(node(styles.bullets)),
  OrderedList.configure(node(styles.numbers)),
  ListItem.configure(node(styles.item)),
  ListKeymap,
  UndoRedo,
];

/** Text only, never copied formatting; lists in it become lists. */
function insertPlain(view: EditorView, text: string): void {
  const doc = view.state.schema.nodeFromJSON(toJSON(text));
  view.dispatch(view.state.tr.replaceSelection(Slice.maxOpen(doc.content)).scrollIntoView());
}

/** The caret, nothing selected, at the start of a list item's first line. */
const atItemStart = ({ empty, $from }: Selection) =>
  empty && $from.parentOffset === 0 && $from.depth >= 2 && $from.node(-1).type.name === "listItem" && $from.index(-1) === 0;

export function ComposerEditor({ ref, value, onChange, onEnter, onArrowUp, onPasteFiles, onPasteText, disabled, ariaLabel, className }: ComposerEditorProps) {
  // The editor is made once; what it calls is read at call time.
  const latest = useRef({ onChange, onEnter, onArrowUp, onPasteFiles, onPasteText, ariaLabel, className });
  useLayoutEffect(() => {
    latest.current = { onChange, onEnter, onArrowUp, onPasteFiles, onPasteText, ariaLabel, className };
  }, [onChange, onEnter, onArrowUp, onPasteFiles, onPasteText, ariaLabel, className]);
  // The text the editor holds: a new `value` that differs came from outside (sent, a draft from another device).
  const held = useRef(value);
  const [initialContent] = useState(() => toJSON(value));
  const editorRef = useRef<Editor | null>(null);
  const syncedEditorRef = useRef<Editor | null>(null);

  const editor = useEditor({
    extensions: EDITOR_EXTENSIONS,
    content: initialContent,
    editable: !disabled,
    editorProps: {
      attributes: () => ({
        class: `${stylex.props(styles.root).className ?? ""} ${latest.current.className ?? ""}`,
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": latest.current.ariaLabel ?? "",
      }),
      handleDOMEvents: {
        // ProseMirror has no use for Esc but marks it handled, and the window's Esc (stop the turn, end a queue edit)
        // leaves alone what is handled. While the input method composes, it is the input method's.
        keydown: (_view, event) => event.key === "Escape" && !event.isComposing && event.keyCode !== 229,
      },
      handleKeyDown(view, event): boolean {
        const ed = editorRef.current;
        if (!ed || event.isComposing || event.keyCode === 229) return false;
        if (event.key === "Enter") {
          if (event.shiftKey) {
            if (event.metaKey || event.ctrlKey || event.altKey) return true;
            if (!ed.isActive("listItem")) return ed.commands.splitBlock();
            // The next item; on an empty one, out of the list (or a level up).
            return ed.commands.splitListItem("listItem") || ed.commands.liftListItem("listItem") || true;
          }
          event.preventDefault();
          latest.current.onEnter({ steer: event.metaKey || event.ctrlKey || event.altKey });
          return true;
        }
        if (event.key === "ArrowUp" && !event.shiftKey && latest.current.onArrowUp?.()) return true;
        const mods = event.metaKey || event.ctrlKey || event.altKey;
        // Backspace at the start of an item takes its marker away (a level up when nested), the text stays: right
        // after `- ` the line is empty again in one press.
        if (event.key === "Backspace" && !mods && !event.shiftKey && atItemStart(view.state.selection)) return ed.commands.liftListItem("listItem");
        // Tab stays in a list even where the item cannot move.
        if (event.key === "Tab" && !mods && ed.isActive("listItem")) {
          if (event.shiftKey) ed.commands.liftListItem("listItem");
          else ed.commands.sinkListItem("listItem");
          return true;
        }
        return false;
      },
      // Copied text reads like what is sent: one line a line, lists with their markers; part of one line is just its text.
      clipboardTextSerializer(slice) {
        let lines = 0;
        slice.content.descendants((n) => {
          if (n.isTextblock) lines++;
          return !n.isTextblock;
        });
        return lines <= 1 ? slice.content.textBetween(0, slice.content.size) : docToText({ type: "doc", content: slice.content.toJSON() ?? [] });
      },
      handlePaste(view, event) {
        const data = event.clipboardData;
        if (!data) return false;
        const files = Array.from(data.items).flatMap((item) => (item.kind === "file" ? [item.getAsFile()].filter((f): f is File => f !== null) : []));
        const plain = data.getData("text/plain");
        // Numbers, Excel and Keynote put the text and a picture of it on the clipboard: that is a text paste.
        const pictureOfText =
          Boolean(plain) && Boolean(data.getData("text/html")) && files.every((f) => f.type.startsWith("image/") && (!f.name || /^image\.\w+$/i.test(f.name)));
        if (files.length > 0 && !pictureOfText && latest.current.onPasteFiles) {
          latest.current.onPasteFiles(files);
          return true;
        }
        if (!plain) return files.length > 0;
        const text = plain.replace(/\r\n?/g, "\n");
        if (!latest.current.onPasteText?.(text)) insertPlain(view, text);
        return true;
      },
    },
    onCreate({ editor: ed }) {
      // React <Activity> hides & destroys the TipTap instance; restore the latest draft immediately when recreated.
      if (held.current && docToText(ed.getJSON()) !== held.current) {
        ed.chain().setMeta("addToHistory", false).setContent(toJSON(held.current), { emitUpdate: false }).run();
      }
    },
    onUpdate({ editor: ed }) {
      held.current = docToText(ed.getJSON());
      latest.current.onChange(held.current);
    },
  });
  useLayoutEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  useEffect(() => {
    if (!editor || editor.view.composing) return;
    const isFreshEditor = syncedEditorRef.current !== editor;
    syncedEditorRef.current = editor;
    if (!isFreshEditor && value === held.current) return;
    held.current = value;
    if (isFreshEditor && docToText(editor.getJSON()) === value) return;
    editor.chain().setMeta("addToHistory", false).setContent(toJSON(value), { emitUpdate: false }).run();
  }, [editor, value]);

  useEffect(() => {
    editor?.setEditable(!disabled, false);
  }, [editor, disabled]);

  // The view exists once EditorContent has mounted it.
  useEffect(() => {
    if (editor?.isInitialized) editor.view.dom.setAttribute("aria-label", ariaLabel ?? "");
  }, [editor, ariaLabel]);

  useImperativeHandle(
    ref,
    () => ({
      focus(end) {
        if (!editor?.isInitialized || !editor.isEditable) return;
        if (end) editor.commands.focus("end", { scrollIntoView: false });
        else editor.view.focus();
      },
      focused: () => Boolean(editor?.isInitialized && editor.isFocused),
      insertText(text) {
        if (!editor?.isInitialized) return;
        insertPlain(editor.view, text);
        editor.view.focus();
      },
    }),
    [editor],
  );

  return <EditorContent editor={editor} />;
}
