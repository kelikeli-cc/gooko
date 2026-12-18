// Coalesces high-frequency streaming `live` WebSocket frames into one IPC call per animation frame (~16ms),
// while preserving strict FIFO ordering before any control/state/entry message so per-conversation `seq` never gaps.

export interface MessageBatcherOptions<M> {
  readonly sendSingle: (message: M) => void;
  readonly sendBatch: (messages: M[]) => void;
  readonly intervalMs?: number;
  readonly maxBatch?: number;
}

export interface MessageBatcher<M> {
  push(message: M): void;
  flush(): void;
  clear(): void;
  pendingCount(): number;
}

const isLive = (message: unknown): boolean => typeof message === "object" && message !== null && "t" in message && message.t === "live";

export function createMessageBatcher<M>({ sendSingle, sendBatch, intervalMs = 16, maxBatch = 64 }: MessageBatcherOptions<M>): MessageBatcher<M> {
  let queue: M[] = [];
  let timer: NodeJS.Timeout | undefined;

  function flush(): void {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    const [first, ...others] = queue;
    if (first === undefined) return;
    const batch = queue;
    queue = [];
    if (others.length === 0) sendSingle(first);
    else sendBatch(batch);
  }

  function push(message: M): void {
    if (isLive(message)) {
      queue.push(message);
      if (queue.length >= maxBatch) {
        flush();
      } else if (timer === undefined) {
        timer = setTimeout(flush, intervalMs);
        timer.unref?.();
      }
      return;
    }
    flush();
    sendSingle(message);
  }

  function clear(): void {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    queue = [];
  }

  return {
    push,
    flush,
    clear,
    pendingCount: () => queue.length,
  };
}
