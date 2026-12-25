// Copies the packages Electron's main process imports at runtime, with all they depend on, out of pnpm's linked store
// into the plain node_modules folder that ships in the app.
import { cpSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

function findPackageRoot(entryPath, expectedName) {
  let dir = dirname(entryPath);
  while (true) {
    const pkgJsonPath = join(dir, "package.json");
    if (existsSync(pkgJsonPath)) {
      const parsed = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
      if (parsed.name === expectedName) return { dir, pkg: parsed, pkgJsonPath };
    }
    const parent = dirname(dir);
    if (parent === dir) throw new Error(`Could not locate package.json for ${expectedName}`);
    dir = parent;
  }
}

/**
 * Stages `seeds`, resolved from `entryFile`. The first version of a package found goes to the top folder; a package that
 * needs another version gets its own copy in a node_modules of its own, as npm lays them out.
 */
export function stageRuntimeDependencies(entryFile, seeds, targetNodeModules) {
  /** The version at each place a package was staged to. */
  const staged = new Map();
  const queue = seeds.map((name) => ({ name, from: entryFile, folders: [targetNodeModules] }));
  while (queue.length > 0) {
    const { name, from, folders } = queue.shift();
    const { dir, pkg, pkgJsonPath } = findPackageRoot(createRequire(from).resolve(name), name);
    // What the package asking for it would find: the nearest folder that holds the name.
    const found = folders.findLast((folder) => staged.has(join(folder, name)));
    if (found && staged.get(join(found, name)) === pkg.version) continue;
    const dest = join(found ? folders.at(-1) : targetNodeModules, name);
    staged.set(dest, pkg.version);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(dir, dest, { recursive: true, dereference: true });
    const inside = [...folders.slice(0, found ? folders.length : 1), join(dest, "node_modules")];
    for (const child of Object.keys(pkg.dependencies ?? {})) queue.push({ name: child, from: pkgJsonPath, folders: inside });
  }
}
