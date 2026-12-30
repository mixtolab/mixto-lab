/**
 * The load test runs by itself in each version (task 24 of F1, ADR 0114). This test watches that it
 * stays so: that the file exists, that it is not skipped or isolated, that it counts with the
 * people of the large size read from `size-targets.ts` (and not with a written number), that its
 * instances are real processes, and that `ci.yml` keeps running all the tests of the repo.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SIZE_TARGETS } from "@mixto/core";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..", "..");
const read = (path: string) => readFileSync(path, "utf8");

describe("la prueba de carga no puede dejar de correr", () => {
  const load = read(join(here, "query-load.test.ts"));

  it("existe y no se salta, no se aísla ni se deja pendiente", () => {
    expect(load).toMatch(/describe\("la carga de la talla grande"/);
    expect(load).not.toMatch(/\b(it|test|describe)\.(skip|only|todo|skipIf|runIf|fails)\b/);
    expect(load).not.toMatch(/\b(xit|xdescribe|xtest|fit|fdescribe)\(/);
  });

  it("cuenta con las personas de la talla grande, leídas de size-targets.ts", () => {
    expect(load).toContain("SIZE_TARGETS.large.concurrentUsers");
    // And not with a hand-written number in its place.
    expect(load).not.toContain(String(SIZE_TARGETS.large.concurrentUsers));
    expect(SIZE_TARGETS.large.concurrentUsers).toBeGreaterThanOrEqual(500);
  });

  it("lanza instancias de verdad (procesos), con su propio grupo para matarlas siempre", () => {
    expect(load).toMatch(/spawn\(process\.execPath/);
    expect(load).toMatch(/detached: true/);
    expect(load).toMatch(/process\.kill\(-each\.pid, "SIGKILL"\)/);
    expect(read(join(here, "..", "..", "e2e", "carga", "instance.ts"))).toMatch(
      /process\.stdin\.on\("end"/,
    );
  });

  it("falla si no hay base, en vez de saltarse callada", () => {
    expect(load).toMatch(/if \(!process\.env\.TEST_DATABASE_URL\) \{\s*throw new Error/);
  });

  it("no se pasa de plazo por el reloj: ninguna espera de la prueba mide milisegundos", () => {
    expect(load).not.toMatch(/toBeLessThan\(\s*\d+\s*\)\s*;?\s*\/\/\s*ms/);
    expect(load).not.toMatch(/performance\.now\(\)|Date\.now\(\)/);
  });

  it("ci.yml corre todas las pruebas del repo, la de carga entre ellas", () => {
    const ci = read(join(root, ".github", "workflows", "ci.yml"));
    // The suite runs in several jobs (ADR 0301), and the app in slices (ADR 0315): all of them, and with
    // no other filter.
    const slices = [...ci.matchAll(/^ {12}command: (.* --filter=@mixto\/web\b.*)$/gm)].map(
      (m) => m[1],
    );
    expect(slices.length).toBeGreaterThan(0);
    expect(slices).toEqual(
      slices.map(
        (_, i) =>
          `pnpm exec turbo run test --only --filter=@mixto/web -- --shard=${i + 1}/${slices.length}`,
      ),
    );
    expect(ci).toMatch(/^ {6}- run: \$\{\{ matrix\.command \}\}$/m);
    const web = JSON.parse(read(join(here, "..", "..", "package.json"))) as {
      scripts: Record<string, string>;
    };
    // The app's `pnpm test` runs vitest over everything its configuration does not exclude.
    expect(web.scripts.test).toMatch(/vitest run/);
    expect(web.scripts.test).not.toMatch(/--exclude|--testPathIgnorePatterns/);
    const config = read(join(here, "..", "..", "vitest.config.ts"));
    // The configuration reserves its connections for it, but does not exclude it.
    expect(config).toMatch(/"src\/server\/query-load\.test\.ts": \d+/);
    const excluded = /exclude:\s*\[([^\]]*)\]/.exec(config)?.[1] ?? "";
    expect(excluded).not.toMatch(/query-load|src\/server|\*\*\/\*\.test/);
  });
});
