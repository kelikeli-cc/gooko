import { parseArgs } from "node:util";

// The command line: `img-shrink [--width N] [--silent] <files...>`.
export function parseOptions(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      width: { type: "string", default: "1200" },
      silent: { type: "boolean", default: false },
    },
  });
  return { width: Number(values.width), silent: values.silent, files: positionals };
}
