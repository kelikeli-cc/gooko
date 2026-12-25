// The scroll lab's scenarios about one control on its own page, without a conversation around it.
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import type { GookoClient } from "../client.ts";
import { Markdown } from "../components/Markdown.tsx";
import { Select } from "../components/ui/Select.tsx";
import { Composer } from "../views/Composer.tsx";

interface Lab {
  readonly root: Root;
  readonly client: GookoClient;
  readonly sleep: (ms: number) => Promise<unknown>;
  readonly truthy: (name: string, ok: boolean, detail: string) => void;
  readonly atMost: (name: string, value: number, limit: number) => void;
}

export const controlScenarios = ({ root, client, sleep, truthy, atMost }: Lab): Record<string, () => Promise<unknown>> => ({
  /** Opens a select at the foot of the window (first-run setup's language): the window itself stays where it is. The
   *  list takes focus before it is placed, which pulled the whole page up to it for one frame. */
  async selectAtTheFoot() {
    const options = ["a", "b", "c"].map((value) => ({ value, label: value }));
    flushSync(() =>
      root.render(
        <div style={{ display: "flex", height: "100%", alignItems: "flex-end" }}>
          <Select options={options} value="b" onChange={() => {}} aria-label="lab" />
        </div>,
      ),
    );
    await sleep(300);
    let moved = 0;
    const onScroll = (event: Event) => {
      if (event.target === document) moved += 1;
    };
    document.addEventListener("scroll", onScroll, true);
    const trigger = document.querySelector<HTMLElement>("[role=combobox]")!;
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    await sleep(500);
    document.removeEventListener("scroll", onScroll, true);
    truthy("the list opened", document.querySelectorAll("[role=option]").length === options.length, "");
    atMost("the window did not scroll", moved, 0);
  },

  /** A diagram taller than a message gives it is made to fit: its last step is not cut off. */
  async tallDiagram() {
    const steps = Array.from({ length: 12 }, (_, i) => `  s${i}[Step ${i}] --> s${i + 1}[Step ${i + 1}]`);
    flushSync(() => root.render(<Markdown client={client}>{["```mermaid", "flowchart TD", ...steps, "```"].join("\n")}</Markdown>));
    const drawn = () => document.querySelector<SVGElement>("[data-streamdown=mermaid] svg[id^=mermaid]");
    for (let i = 0; i < 100 && !drawn(); i++) await sleep(100);
    await sleep(300);
    const svg = drawn();
    truthy("it is drawn", svg !== null, "");
    const box = svg?.closest("[data-streamdown=mermaid]")?.getBoundingClientRect().bottom ?? 0;
    atMost("nothing of it is below its box", (svg?.getBoundingClientRect().bottom ?? Number.POSITIVE_INFINITY) - box, 0);
  },

  /** A diagram seen before, its conversation opened again with only the diagram's foot in view: it is drawn, and what
   *  stands under it stays where it is meanwhile. */
  async diagramSeenAgain() {
    const text = ["```mermaid", "flowchart TD", "  a[Open] --> b[Read]", "  b --> c[Close]", "```", "", "After it."].join("\n");
    const block = () => document.querySelector("[data-streamdown=mermaid-block], [data-language=mermaid]");
    const drawn = async () => {
      for (let i = 0; i < 100 && !document.querySelector("[data-streamdown=mermaid] svg[id^=mermaid]"); i++) await sleep(50);
      await sleep(100);
      return document.querySelector("[data-streamdown=mermaid] svg[id^=mermaid]") !== null;
    };
    const page = (key: string) => (
      <div key={key} id="lab-page" style={{ height: 300, overflowY: "auto" }}>
        <Markdown client={client}>{text}</Markdown>
        <div style={{ height: 600 }} />
      </div>
    );
    flushSync(() => root.render(page("first")));
    let least = Number.POSITIVE_INFINITY;
    const first = setInterval(() => {
      const after = [...document.querySelectorAll("#lab-page p")].at(-1)?.getBoundingClientRect().top ?? 0;
      least = Math.min(least, after - document.querySelector("#lab-page")!.getBoundingClientRect().top);
    }, 5);
    await drawn();
    clearInterval(first);
    truthy("the first time, what stands under it never comes up into its room", least >= 250, `${least}`);
    const height = block()?.getBoundingClientRect().height ?? 0;
    flushSync(() => root.render(page("again")));
    let moved = 0;
    const watch = setInterval(() => {
      moved = Math.max(moved, Math.abs((block()?.getBoundingClientRect().height ?? 0) - height));
    }, 5);
    document.querySelector("#lab-page")!.scrollTop = height - 40;
    truthy("it is drawn with only its foot in view", await drawn(), "");
    clearInterval(watch);
    atMost("its height did not change", moved, 1);
  },

  /** Esc in the composer stops the running turn, unless it is for the input method or for something open above it. */
  async escapeInTheComposer() {
    let stops = 0;
    const onStop = () => {
      stops += 1;
    };
    const menu = (open: boolean) => (
      <div data-chat-column="">
        {open && <div data-menu="">menu</div>}
        <Composer draftKey="lab-esc" running models={{ models: [] }} onSend={async () => true} onStop={onStop} />
      </div>
    );
    flushSync(() => root.render(menu(false)));
    await sleep(500);
    const input = document.querySelector<HTMLElement>("[contenteditable=true]")!;
    input.focus();
    const esc = (init: KeyboardEventInit = {}) =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", keyCode: 27, bubbles: true, cancelable: true, ...init }));
    esc();
    truthy("it stops the turn", stops === 1, `${stops}`);
    esc({ isComposing: true });
    esc({ keyCode: 229 });
    truthy("not while the input method composes", stops === 1, `${stops}`);
    flushSync(() => root.render(menu(true)));
    esc();
    truthy("not with a menu open", stops === 1, `${stops}`);
  },
});
