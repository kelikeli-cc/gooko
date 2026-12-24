// Reads a CSV or TSV file's rows for its preview (quoted cells as in RFC 4180).

/** The separator a table uses: a tab in a `.tsv`, else whichever of comma, semicolon and tab the first line has most of. */
export function delimiterOf(name: string, text: string): string {
  if (/\.tsv$/i.test(name)) return "\t";
  const first =
    text
      .slice(0, 4096)
      .split(/\r?\n/, 1)[0]
      ?.replace(/"[^"]*"/g, "") ?? "";
  const count = (d: string) => first.split(d).length;
  return [",", ";", "\t"].reduce((best, d) => (count(d) > count(best) ? d : best));
}

/** At most `maxRows` rows, and whether there are more; blank lines are left out. */
export function parseDelimited(text: string, delimiter: string, maxRows: number): { rows: string[][]; more: boolean } {
  const rows: string[][] = [];
  const src = text.replace(/^\uFEFF/, "");
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i <= src.length; i += 1) {
    const ch = src[i];
    if (quoted && ch !== undefined) {
      if (ch !== '"') cell += ch;
      else if (src[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
      continue;
    }
    if (ch === '"' && cell === "") quoted = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === undefined) {
      row.push(cell.replace(/\r$/, ""));
      if (row.some((c) => c !== "")) {
        if (rows.length === maxRows) return { rows, more: true };
        rows.push(row);
      }
      row = [];
      cell = "";
    } else cell += ch;
  }
  return { rows, more: false };
}
