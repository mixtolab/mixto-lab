// The gate comes from a copy of main that carries no dependencies: `pg` is loaded from the tree
// under test. Only the scripts that run as a separate process use it (`rastro-base.mjs` and
// `residuos-base.mjs`), never the process that gives the verdict.
import { createRequire } from "node:module";
import { join } from "node:path";

/** Where `pg` is looked for inside the tree: the packages that declare it. */
const FROM_DIR = ["packages/db", "packages/platform", "packages/connector-postgres"];

export function loadPg(tree) {
  for (const folder of FROM_DIR) {
    try {
      return createRequire(join(tree, folder, "package.json"))("pg");
    } catch {
      // try the next one
    }
  }
  return null;
}
