#!/usr/bin/env node
import { parseOptions } from "./options.js";

const options = parseOptions(process.argv.slice(2));
for (const file of options.files) {
  if (!options.silent) console.log(`shrinking ${file} to ${options.width}px`);
}
