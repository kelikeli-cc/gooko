// Which buttons end the composer's row, and which of them is the filled one.

export interface ComposerSituation {
  /** A turn runs: what is sent waits in the queue. */
  readonly running: boolean;
  /** Stop applies: a turn runs, or something else that can be stopped (a compaction, a message on its way). */
  readonly stoppable: boolean;
  /** This composer's message is on its way to the server; it has left the box already. */
  readonly busy: boolean;
  /** Text or uploaded files to send. */
  readonly hasPayload: boolean;
  /** Files still uploading, or that failed to: nothing is sent until they are done or taken out. */
  readonly filesPending: boolean;
  readonly disabled: boolean;
}

export interface ComposerActions {
  /** `primary`: filled, alone in the row. `secondary`: beside the send button. */
  readonly stop: "primary" | "secondary" | undefined;
  /** `waiting`: there, but it cannot be pressed. */
  readonly send: "ready" | "waiting" | undefined;
  /** The send button says "Queue". */
  readonly queues: boolean;
}

/**
 * Stop has the send button's place only while the box is empty. With something in it the send button stays, also while
 * a file uploads: were it to go, Stop would move under the pointer that was about to press it.
 */
export function composerActions({ running, stoppable, busy, hasPayload, filesPending, disabled }: ComposerSituation): ComposerActions {
  const something = !busy && (hasPayload || filesPending);
  const stop = !stoppable ? undefined : something ? "secondary" : "primary";
  const ready = something && !filesPending && !disabled;
  return { stop, send: ready ? "ready" : stop === "primary" ? undefined : "waiting", queues: running && something };
}
