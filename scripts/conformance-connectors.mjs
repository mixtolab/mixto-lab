// Runs the conformance suite of all the repo's connectors, one after another.
//
// Each connector (`packages/connector-*`) says which its harness is in its own package.json:
//
//   "mixto": { "conformance": "src/testing/harness.ts#myHarness" }
//
// That way CI does not list connectors: adding one does not require touching CI (ADR 0044). A connector without
// that line is an error, it is not skipped silently. The made-up connectors of the
// `@mixto/connectors` package are run the same way, with their three harnesses.
//
// Usage: node scripts/conformance-connectors.mjs [folder-id ...]   (with no arguments, all)
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { calledDirectly } from "../deploy/direct-call.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MEMORY = ["memorySqlHarness", "memoryRowsHarness", "memoryInlineHarness"];

/** The repo's harnesses: `{ name, target }`, where `target` is what `pnpm conformance` receives. */
export function discoverHarnesses(root) {
  const found = MEMORY.map((name) => ({
    name,
    target: `packages/connectors/src/testing/memory-harness.ts#${name}`,
  }));
  const problems = [];
  const packages = join(root, "packages");
  for (const dir of readdirSync(packages).sort()) {
    if (!dir.startsWith("connector-")) continue;
    const file = join(packages, dir, "package.json");
    if (!existsSync(file)) continue;
    const declared = JSON.parse(readFileSync(file, "utf8"))?.mixto?.conformance;
    if (typeof declared !== "string" || !declared.includes("#")) {
      problems.push(
        `packages/${dir}/package.json: "mixto.conformance" is missing ("src/testing/harness.ts#harnessName")`,
      );
      continue;
    }
    const [path] = declared.split("#");
    if (!existsSync(join(packages, dir, path ?? ""))) {
      problems.push(`packages/${dir}: the harness "${declared}" does not exist`);
      continue;
    }
    found.push({ name: dir, target: `packages/${dir}/${declared}` });
  }
  return { found, problems };
}

if (calledDirectly(import.meta.url)) {
  const only = process.argv.slice(2);
  const { found, problems } = discoverHarnesses(ROOT);
  const chosen =
    only.length === 0 ? found : found.filter((h) => only.some((o) => h.target.includes(`/${o}/`)));
  let failed = problems.length;
  if (only.length > 0) {
    const unknown = only.filter((o) => !found.some((h) => h.target.includes(`/${o}/`)));
    for (const name of unknown) {
      console.error(
        `FAILED there is no connector called "${name}" (looked for "packages/${name}")`,
      );
      failed += 1;
    }
  }
  for (const problem of problems) console.error(`FALLA ${problem}`);
  for (const harness of chosen) {
    console.log(`\n== Conformidad: ${harness.name} ==`);
    const run = spawnSync("pnpm", ["conformance", harness.target], { cwd: ROOT, stdio: "inherit" });
    if (run.status !== 0) {
      failed += 1;
      console.error(`FALLA ${harness.target}`);
    }
  }
  console.log(`\nHarnesses run: ${chosen.length}, with failures: ${failed}.`);
  process.exit(failed === 0 ? 0 : 1);
}
