// A task for the tests: a session's conversation, with what the case needs on it.
import type { Store } from "../src/store.ts";
import type { TaskFieldsInput, Tasks, TaskView } from "../src/tasks/tasks.ts";

let count = 0;

export interface TaskInput extends Omit<TaskFieldsInput, "list"> {
  readonly id?: string;
  readonly userId?: string;
  readonly list: string;
  readonly project?: string;
}

export function makeTask(store: Store, tasks: Tasks, input: TaskInput): TaskView {
  const { id = `s-${++count}`, userId = "u1", list, project, title = id, ...fields } = input;
  store.upsertConversation({ id, kind: "session", cwd: "/tmp", title, userId, ownerConversation: list, ...(project ? { project } : {}) });
  return Object.keys(fields).length ? tasks.update(id, fields) : tasks.get(id)!;
}
