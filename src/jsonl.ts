// Newline-delimited JSON read off a pipe (a conversation's agent, the model sign-in worker). Lines end at LF alone, not as `readline`
// ends them: it also splits on U+2028 and U+2029, which JSON.stringify leaves raw inside strings, so one record with a
// pasted key or address holding either would arrive as two lines that do not parse.
import { StringDecoder } from "node:string_decoder";

/** A function to give each chunk read: it calls `onLine` with each whole line, less a trailing CR; empty ones skipped. */
export function jsonLines(onLine: (line: string) => void): (chunk: Buffer | string) => void {
  let buffer = "";
  // A multi-byte character (Chinese text) can be split across pipe chunks: decode as a stream, never per chunk.
  const decoder = new StringDecoder("utf8");
  return (chunk) => {
    const startSearch = buffer.length;
    buffer += typeof chunk === "string" ? chunk : decoder.write(chunk);
    let newline = buffer.indexOf("\n", startSearch);
    if (newline === -1) return;
    let offset = 0;
    while (newline !== -1) {
      const line = buffer.slice(offset, newline).replace(/\r$/, "");
      offset = newline + 1;
      if (line) onLine(line);
      newline = buffer.indexOf("\n", offset);
    }
    buffer = buffer.slice(offset);
  };
}
