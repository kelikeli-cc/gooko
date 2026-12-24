// Pi bridge tool for appending durable project-scoped notes (`~/.gooko/projects/<id>/memory/notes.md`).

import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { HostCall } from "./host.ts";

type JsonWrap = (value: unknown) => { content: { type: "text"; text: string }[]; details: unknown };

const NOTE_PROJECT_DESCRIPTION =
  "Append one durable project note (single line, <= 300 chars) to the project's memory/notes.md. " +
  "Keep only project-specific knowledge future sessions cannot look up in the repository and would get wrong without knowing " +
  "(local host quirks, external service behavior, why a trade-off was chosen). " +
  "Leave out what changed (git has it), task progress or ticket choices, operating steps (put in project skills), " +
  "standing rules for every turn (put in project instructions), personal preferences or cross-project facts (keep in personal memory/), " +
  "and any secrets or tokens. Read existing project notes first; do not duplicate an existing line. Saving nothing is normal.";

export function createNoteProjectTool(host: HostCall, json: JsonWrap, options?: { readonly isSession?: boolean }) {
  if (options?.isSession) {
    return defineTool({
      name: "note_project",
      label: "Note project",
      description: NOTE_PROJECT_DESCRIPTION,
      parameters: Type.Object({
        note: Type.String({ description: "One single-line durable fact (<= 300 chars; no newlines, no secrets). Gooko adds today's date" }),
      }),
      async execute(_id, params) {
        return json(await host("note_project", params));
      },
    });
  }
  return defineTool({
    name: "note_project",
    label: "Note project",
    description: NOTE_PROJECT_DESCRIPTION,
    parameters: Type.Object({
      project: Type.String({ description: "Project id (see <gooko-projects>)" }),
      note: Type.String({ description: "One single-line durable fact (<= 300 chars; no newlines, no secrets). Gooko adds today's date" }),
    }),
    async execute(_id, params) {
      return json(await host("note_project", params));
    },
  });
}
