// A Markdown table with a copy button on hover: Markdown as text, a plain HTML table for apps that paste tables.

import { type ReactNode, useEffect, useRef, useState } from "react";
import { extractTableDataFromElement, tableDataToMarkdown } from "streamdown";
import { IconCheckmark1, IconSquareBehindSquare1 } from "@/icons/central";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";

/** The table without the app's classes, avatars and attributes, so a paste keeps only rows and cells. */
function plainTableHtml(table: HTMLTableElement): string {
  const copy = table.cloneNode(true) as HTMLTableElement;
  for (const node of copy.querySelectorAll('img, [aria-hidden="true"]')) node.remove();
  // Streamdown draws bold as a span; the paste should stay bold.
  for (const span of copy.querySelectorAll('[data-streamdown="strong"]')) {
    const strong = document.createElement("strong");
    strong.append(...span.childNodes);
    span.replaceWith(strong);
  }
  for (const el of [copy, ...copy.querySelectorAll("*")]) {
    for (const attr of [...el.attributes]) {
      if (attr.name !== "href" && attr.name !== "colspan" && attr.name !== "rowspan") el.removeAttribute(attr.name);
    }
  }
  return copy.outerHTML;
}

export function MarkdownTable({ children }: { children?: ReactNode }) {
  const t = useT();
  const tableRef = useRef<HTMLTableElement>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = () => {
    const table = tableRef.current;
    if (!table) return;
    const markdown = tableDataToMarkdown(extractTableDataFromElement(table));
    const item = new ClipboardItem({
      "text/plain": new Blob([markdown], { type: "text/plain" }),
      "text/html": new Blob([plainTableHtml(table)], { type: "text/html" }),
    });
    navigator.clipboard.write([item]).then(
      () => setCopied(true),
      () => {},
    );
  };

  const label = copied ? t("tool.copied") : t("chat.copyTable");
  return (
    <div data-streamdown="table-wrapper">
      <div>
        <table data-streamdown="table" ref={tableRef}>
          {children}
        </table>
      </div>
      <button type="button" data-streamdown="table-copy-button" aria-label={label} title={label} onClick={copy}>
        <Icon icon={copied ? IconCheckmark1 : IconSquareBehindSquare1} size={14} />
      </button>
    </div>
  );
}
