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

export const sessionFoldersBusy = (id: string): boolean => working.has(id);

const closing = new Map<string, Promise<unknown>>();

/** The part of putting a session away that ends with it marked archived (or refused): what is sent meanwhile waits for it. */
export async function whileClosing<T>(id: string, work: () => Promise<T>): Promise<T> {
  const job = work();
  closing.set(id, job);
  try {
    return await job;
  } finally {
    if (closing.get(id) === job) closing.delete(id);
  }
}

/** Ends when the session is marked archived, or is not going to be; undefined when it is not being put away. */
export const sessionClosing = (id: string): Promise<unknown> | undefined => closing.get(id)?.catch(() => undefined);
