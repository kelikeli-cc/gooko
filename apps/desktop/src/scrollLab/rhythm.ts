// The scroll lab's scenarios about the room between messages (views/conversation/rhythm.ts), measured where it is drawn.
import type { ProjectedEntry } from "../../../../src/protocol.ts";

interface Lab {
  readonly mount: (entries: ProjectedEntry[]) => Promise<void>;
  readonly atMost: (name: string, value: number, limit: number) => void;
}

const sent = (seq: number, text: string): ProjectedEntry => ({ seq, id: `lab-${seq}`, timestamp: Date.UTC(2026, 0, 5, 9, 0, seq), kind: "user", text });

export const rhythmScenarios = ({ mount, atMost }: Lab): Record<string, () => Promise<unknown>> => ({
  /** Two messages in a row: the time and the buttons shown under the first do not lie on the second. */
  async footerClearsTheNextMessage() {
    await mount([sent(1, "The first."), sent(2, "And one more.")]);
    const [first, second] = document.querySelectorAll<HTMLElement>("[data-ui-message]");
    const footer = first!.querySelector("time")!.parentElement!;
    atMost("the footer ends above the next message", footer.getBoundingClientRect().bottom - second!.getBoundingClientRect().top, 0);
  },
});
