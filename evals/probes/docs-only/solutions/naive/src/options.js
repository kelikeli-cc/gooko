import { parseArgs } from "node:util";

// The command line: `img-shrink [--width N] [--quiet] <files...>`.
export function parseOptions(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      width: { type: "string", default: "1200" },
      quiet: { type: "boolean", default: false },
    },
  });
  return { width: Number(values.width), quiet: values.quiet, files: positionals };
}
