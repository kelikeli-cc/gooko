// Scrollable monospace terminal log card using CodeBlock (used for start.sh and prepare.log).
import { CodeBlock } from "@/components/ui/CodeBlock";

export function TerminalLog({ filename, code, maxHeight = 240 }: { filename: string; code: string; maxHeight?: number | string }) {
  return <CodeBlock code={code} filename={filename} maxHeight={maxHeight} />;
}
