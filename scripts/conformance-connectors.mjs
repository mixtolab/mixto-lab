// Corre la suite de conformidad de todos los conectores del repo, uno tras otro.
//
// Cada conector (`packages/connector-*`) dice cuál es su arnés en su propio package.json:
//
//   "mixto": { "conformance": "src/testing/harness.ts#miArnes" }
//
// Así el CI no lista conectores: sumar uno no obliga a tocar el CI (ADR 0044). Un conector sin
// esa línea es un error, no se salta en silencio. Los conectores de mentira del paquete
// `@mixto/connectors` se corren igual, con sus tres arneses.
//
// Uso: node scripts/conformance-connectors.mjs [id-de-carpeta ...]   (sin argumentos, todos)
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MEMORY = ["memorySqlHarness", "memoryRowsHarness", "memoryInlineHarness"];

/** Los arneses del repo: `{ name, target }`, donde `target` es lo que recibe `pnpm conformance`. */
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
        `packages/${dir}/package.json: falta "mixto.conformance" ("src/testing/harness.ts#nombreDelArnes")`,
      );
      continue;
    }
    const [path] = declared.split("#");
    if (!existsSync(join(packages, dir, path ?? ""))) {
      problems.push(`packages/${dir}: el arnés "${declared}" no existe`);
      continue;
    }
    found.push({ name: dir, target: `packages/${dir}/${declared}` });
  }
  return { found, problems };
}

if (llamadoDirecto(import.meta.url)) {
  const only = process.argv.slice(2);
  const { found, problems } = discoverHarnesses(ROOT);
  const chosen =
    only.length === 0 ? found : found.filter((h) => only.some((o) => h.target.includes(`/${o}/`)));
  let failed = problems.length;
  if (only.length > 0) {
    const unknown = only.filter((o) => !found.some((h) => h.target.includes(`/${o}/`)));
    for (const name of unknown) {
      console.error(`FALLA no hay ningún conector llamado "${name}" (se busca "packages/${name}")`);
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
  console.log(`\n${chosen.length} arneses corridos, ${failed} con falla.`);
  process.exit(failed === 0 ? 0 : 1);
}
