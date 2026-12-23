// GET /v1/export: the person's data as one ZIP (src/export/archive.ts), written to the connection as it is read, so the
// apps download it like any other file and stop it by closing the connection. HEAD says how much the files in it take
// (`x-gooko-files-bytes`), for the apps to show before.
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { queryPersonFiles } from "../files/store.ts";
import type { GookoHome } from "../home.ts";
import type { Localizer } from "../local-text.ts";
import type { Store } from "../store.ts";
import { calendarDay, personTimeZone } from "../time-zone.ts";
import { exportedFiles } from "./archive.ts";
import { zip } from "./zip.ts";

/** People whose export is being written: one at a time each. */
const exporting = new Set<string>();

export interface ExportCall {
  readonly home: GookoHome;
  readonly store: Store;
  readonly userId: string;
  readonly deviceId: string;
  /** `?files=0`: without the pictures and files. */
  readonly withFiles: boolean;
  readonly say: Localizer;
}

export async function handleExport({ home, store, userId, deviceId, withFiles, say }: ExportCall, request: IncomingMessage, response: ServerResponse) {
  const day = calendarDay(Date.now(), personTimeZone(store, userId));
  const headers = {
    "content-type": "application/zip",
    "content-disposition": `attachment; filename="gooko-export-${day}.zip"`,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  };
  if (request.method === "HEAD") {
    const bytes = queryPersonFiles(store.files.db, userId).reduce((sum, file) => sum + file.size, 0);
    response.writeHead(200, { ...headers, "x-gooko-files-bytes": String(bytes) }).end();
    return;
  }
  if (exporting.has(userId)) {
    response.writeHead(429, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    response.end(
      JSON.stringify({ error: say("An export is already running. Wait for it to finish, or cancel it.", "已有一个导出在进行，请等它完成，或先取消") }),
    );
    return;
  }
  exporting.add(userId);
  try {
    response.writeHead(200, headers);
    const check = () => {
      if (!store.isDeviceActive(deviceId)) throw new Error("device removed");
    };
    await pipeline(Readable.from(zip(exportedFiles({ home, store, userId, withFiles, say, check })), { objectMode: false }), response);
  } catch (error) {
    // Closing the connection early is how an app cancels. Anything else cuts it too, so the app knows the file is not whole.
    if ((error as NodeJS.ErrnoException).code !== "ERR_STREAM_PREMATURE_CLOSE") console.error(`export: ${String(error)}`);
  } finally {
    exporting.delete(userId);
  }
}
