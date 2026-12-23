// What makes, sets up again or puts away a session's folders runs one at a time per session: a message sent while its
// folder is being cleaned up waits for that to end, then has it made again (src/sessions/revive.ts).

const working = new Map<string, Promise<unknown>>();

export function withSessionFolders<T>(id: string, work: () => Promise<T>): Promise<T> {
  const job = (working.get(id) ?? Promise.resolve()).then(work);
  const settled = job.catch(() => undefined);
  working.set(id, settled);
  void settled.finally(() => {
    if (working.get(id) === settled) working.delete(id);
  });
  return job;
}

/** Ends when what is at work on the session's folders now has ended; undefined when nothing is. */
export const sessionFoldersBusy = (id: string): Promise<unknown> | undefined => working.get(id);
