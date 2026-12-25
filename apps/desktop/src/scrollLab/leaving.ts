// The scroll lab's scenarios about leaving the bottom by scrolling up while a reply arrives, and coming back to it.

interface Place {
  readonly id: string;
  readonly off: number;
}
interface Lab {
  /** The history, settled: its last reply is the latest. */
  readonly open: () => Promise<void>;
  /** The last reply's first paragraph, and where its top is. */
  readonly lastReply: () => { readonly top: () => number; readonly steps: () => boolean; readonly room: () => number };
  /** Opens the history and sends the turn's message; the list is at the bottom. */
  readonly start: () => Promise<void>;
  /** Replays the turn; `at[tag]` runs after the step with that tag. The bottom distance after every step. */
  readonly replay: (at: Record<string, () => Promise<void>>) => Promise<readonly { readonly dist: number }[]>;
  readonly readerScroll: (dy: number, speed?: number) => Promise<void>;
  readonly sleep: (ms: number) => Promise<unknown>;
  readonly dist: () => number;
  readonly firstVisible: () => Place;
  readonly driftOf: (was: Place) => number;
  readonly atLeast: (name: string, value: number, limit: number) => void;
  readonly atMost: (name: string, value: number, limit: number) => void;
  readonly limits: { readonly bottom: number; readonly hold: number };
}

export function replyIn(row: HTMLElement, boxTop: () => number): ReturnType<Lab["lastReply"]> {
  const paragraph = row.querySelector("[data-final-answer] p")!;
  // Over the reply, as the steps of an earlier one open from under it.
  const over = (el: Element) => Boolean(el.compareDocumentPosition(paragraph) & Node.DOCUMENT_POSITION_FOLLOWING);
  return {
    top: () => paragraph.getBoundingClientRect().top - boxTop(),
    /** What its turn takes under its last line. */
    room: () => row.querySelector("article")!.getBoundingClientRect().bottom - row.querySelector("[data-final-answer]")!.getBoundingClientRect().bottom,
    steps: () => [...row.querySelectorAll("button[aria-expanded]")].some(over),
  };
}

/** Pixels per second: some 20 px a frame at 60 Hz, as a hand on a trackpad. */
const SLOW = 1200;

export const leavingScenarios = (lab: Lab): Record<string, () => Promise<unknown>> => ({
  /** Reading the latest reply when another turn begins: it stays, and so does the line of its steps over it. */
  async newTurnWhileReadingReply() {
    let drift = Number.POSITIVE_INFINITY;
    let stayed = false;
    await lab.open();
    await lab.readerScroll(-150, SLOW);
    await lab.sleep(300);
    const reply = lab.lastReply();
    const before = reply.top();
    await lab.replay({
      "thinking:40": async () => {
        drift = Math.abs(reply.top() - before);
        stayed = reply.steps();
      },
    });
    lab.atLeast("the line is still there", Number(stayed), 1);
    lab.atMost("the reply stays put", drift, lab.limits.hold);
  },

  /** At the bottom when another turn begins: the line over the last reply goes, and it still follows. */
  async newTurnTakesTheLine() {
    await lab.open();
    const reply = lab.lastReply();
    const had = reply.steps();
    const log = await lab.replay({});
    lab.atLeast("the line was there, and left", Number(had && !reply.steps()), 1);
    lab.atMost("closed steps take no room under it", reply.room(), 0.5);
    lab.atMost("follows every step", Math.max(...log.map((step) => step.dist)), lab.limits.bottom);
  },

  /** Up while the steps fold above the answer, which resizes the list on every frame: it lets go of the bottom at once. */
  async upWhileStepsFold() {
    let away = 0;
    let was: Place | undefined;
    await lab.start();
    await lab.replay({
      "answer:15": async () => {
        await lab.readerScroll(-150, SLOW);
        away = lab.dist();
        await lab.sleep(400); // the fold ends
        was = lab.firstVisible();
      },
    });
    lab.atLeast("the scroll moved the reader", away, 100);
    lab.atMost("what they read stays put", was ? lab.driftOf(was) : Number.POSITIVE_INFINITY, lab.limits.hold);
  },

  /** Up by two lines while the answer streams: it stays there, and going back down follows again. */
  async upALittleThenBack() {
    let was: Place | undefined;
    let drift = Number.POSITIVE_INFINITY;
    await lab.start();
    const log = await lab.replay({
      "answer:40": async () => {
        await lab.sleep(400);
        await lab.readerScroll(-40, SLOW);
        await lab.sleep(400); // no longer scrolling when the answer grows
        was = lab.firstVisible();
      },
      "answer:70": async () => {
        if (was) drift = lab.driftOf(was);
        await lab.readerScroll(3000);
        await lab.sleep(100);
      },
    });
    lab.atMost("the answer grows below the reader", drift, lab.limits.hold);
    lab.atMost("follows again to the end", log.at(-1)!.dist, lab.limits.bottom);
  },
});
