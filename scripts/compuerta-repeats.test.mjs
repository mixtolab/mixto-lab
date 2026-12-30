// The test gate from start to end (ADR 0139): the new or changed tests run again, against main and with
// the machine loaded. The pieces are in `compuerta-k1.test.mjs` and `compuerta-k2.test.mjs`.
import assert from "node:assert/strict";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  block,
  buildPr,
  folder,
  green,
  MAIN_FILES,
  next,
  ROOT,
  red,
  runCommand,
  SUBTRACT_TEST,
  SUM_TEST,
  write,
} from "./compuerta/testing/gate.mjs";

describe("a test that stays green without what it claims to test (K1)", { concurrency: 4 }, () => {
  /** A PR that changes `add`, adds one test that depends on the change and two that do not. */
  const k1Pr = () =>
    buildPr((r) => {
      write(
        r,
        "packages/one/src/add.ts",
        "export const add = (a: number, b: number): number => a + b;\nexport const ZERO = 0;\n",
      );
      write(
        r,
        "packages/one/src/add.test.ts",
        `${SUM_TEST.replace('import { add } from "./add";', 'import * as mod from "./add";\nconst { add } = mod;')}
it("depends on the change", () => {
  expect(Reflect.get(mod, "ZERO")).toBe(0);
});

it("does not depend on the change", () => {
  expect(add(2, 2)).toBe(4);
});
`,
      );
      write(
        r,
        "scripts/hello.test.mjs",
        `${MAIN_FILES["scripts/hello.test.mjs"]}
test("a node one that depends on nothing", () => {
  assert.equal(2, 1 + 1);
});
`,
      );
    });
  const ADDED_TEST = "packages/one/src/add.test.ts :: does not depend on the change";
  const NODE_TEST = "scripts/hello.test.mjs :: a node one that depends on nothing";

  it("flags with file and line the new one that passes with main, and only that; declared, it gives green", async () => {
    const repo = k1Pr();
    const r = await runCommand(repo);
    red(
      r,
      /also passes with main's code: packages\/one\/src\/add\.test\.ts :: does not depend on the change\n\s+packages\/one\/src\/add\.test\.ts:\d+ \(it is new\)/,
    );
    assert.match(r.output, /scripts\/hello\.test\.mjs:\d+ \(it is new\)/);
    assert.match(r.output, /new or changed ones that also pass: 2/);
    // Neither the one that depends on the change nor the untouched ones of main.
    assert.doesNotMatch(r.output, /igual-con-main: [^\n]*(adds two|adds with zero|:: hello)/);
    assert.doesNotMatch(r.output, /igual-con-main: [^\n]*add\.test\.ts :: depends/);
    const declaredEntry = await runCommand(repo, {
      body: block(
        `igual-con-main: ${ADDED_TEST} | guard of a behaviour that was already there`,
        `igual-con-main: ${NODE_TEST} | guard of a behaviour that was already there`,
      ),
    });
    green(declaredEntry);
  });

  it("a test of main that the PR changes and still passes with main also asks for a reason", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/subtract.test.ts",
        SUBTRACT_TEST.replace("5, 2)).toBe(3)", "9, 2)).toBe(7)"),
      ),
    );
    const r = await runCommand(repo);
    red(r, /subtract\.test\.ts:\d+ \(the PR changes it\)/);
  });

  it("an assertion against itself is red with file and line", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/subtract.test.ts",
        SUBTRACT_TEST.replace("toBe(3);", "toBe(3);\n  expect(subtract.name).toBe(subtract.name);"),
      ),
    );
    const r = await runCommand(repo);
    red(r, /subtract\.test\.ts:6 compares a value with itself/);
    green(
      await runCommand(repo, {
        body: block(
          "contra-si-misma: packages/one/src/subtract.test.ts | checks that it does not change",
          "igual-con-main: packages/one/src/subtract.test.ts :: subtracts two numbers | it only adds that guard",
        ),
      }),
    );
  });

  it('if the run against main exits badly without saying what failed, it is not "none passes": it is declared', async () => {
    // Only with main's code (without `pr-only`) is a rejected promise left uncaught: vitest exits
    // badly with no failed test and it is not known which tests pass.
    const repo = buildPr((r) => {
      write(r, "packages/three/src/pr-only.ts", "export const READY = true;\n");
      write(
        r,
        "packages/three/src/new.test.ts",
        `import { existsSync } from "node:fs";\nimport { expect, it } from "vitest";\n\nit("odd", () => {\n  if (!existsSync(new URL("./pr-only.ts", import.meta.url))) Promise.reject(new Error("loose"));\n  expect(1).toBeGreaterThan(0);\n});\n`,
      );
    });
    const r = await runCommand(repo);
    red(
      r,
      /It could not be known which tests of packages\/three\/src\/new\.test\.ts pass [^\n]*without a single failed test or file/,
    );
    green(
      await runCommand(repo, {
        body: block(
          "igual-con-main-archivo: packages/three/src/new.test.ts | it is the test of an uncaught error",
        ),
      }),
    );
  });

  it("if against main's code vitest leaves no report, it is red and declaring the file does not fix it", async () => {
    // A fake vitest that only in C (the only step that asks for each test's line) exits without
    // leaving a report; in the other steps the real one runs.
    const fake = join(folder, `vitest-${next()}`);
    writeFileSync(
      fake,
      `#!/bin/sh\ncase "$*" in *--includeTaskLocation*) echo broken >&2; exit 1 ;; esac\nexec "${join(ROOT, "node_modules/.bin/vitest")}" "$@"\n`,
    );
    chmodSync(fake, 0o755);
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/subtract.test.ts",
        SUBTRACT_TEST.replace("5, 2)).toBe(3)", "9, 2)).toBe(7)"),
      ),
    );
    const reason =
      /It could not be checked which tests pass with main's code: packages\/one: vitest left no report/;
    red(await runCommand(repo, { env: { COMPUERTA_VITEST: fake } }), reason);
    red(
      await runCommand(repo, {
        env: { COMPUERTA_VITEST: fake },
        body: block("igual-con-main-archivo: packages/one/src/subtract.test.ts | it must not help"),
      }),
      reason,
    );
  });

  it("a package the PR adds whole cannot pass with main: it is neither flagged nor breaks", async () => {
    const repo = buildPr((r) => {
      write(
        r,
        "packages/new/package.json",
        '{"name":"@fx/new","type":"module","scripts":{"test":"vitest run"}}\n',
      );
      write(
        r,
        "packages/new/src/n.test.ts",
        'import { expect, it } from "vitest";\n\nit("of the new package", () => {\n  expect(1).toBeGreaterThan(0);\n});\n',
      );
    });
    const r = await runCommand(repo);
    green(r);
    assert.match(r.output, /1 because their file does not load or their package is not on main/);
  });
});

describe("a test that depends on the clock or on the load (K2)", { concurrency: 4 }, () => {
  const SLEEPS = ["sl", "eep"].join("");

  it("a wait or a measured time the PR adds is red with file and line; declared, green", async () => {
    const repo = buildPr((r) =>
      write(
        r,
        "packages/one/src/testing/helper.ts",
        `${MAIN_FILES["packages/one/src/testing/helper.ts"]}
export const ${SLEEPS} = (ms: number): Promise<void> => new Promise((ready) => ready());
export const now = (): number => Date.now();
`,
      ),
    );
    const r = await runCommand(repo);
    red(r, /packages\/one\/src\/testing\/helper\.ts:\d+ \(measured time\): export const now/);
    const declaredEntry = await runCommand(repo, {
      body: block("reloj: packages/one/src/testing/helper.ts | it only gives the time to a date"),
    });
    green(declaredEntry);
    assert.match(declaredEntry.output, /DECLARES 1 change/);
  });

  /**
   * A fake load process that, while it is running, leaves a mark: that way a planted test knows it
   * runs under load without depending on how long anything takes.
   */
  const burnerWithMark = () => {
    const marker = join(folder, `marca-${next()}`);
    const script = `${marker}.mjs`;
    writeFileSync(
      script,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(marker)}, "loaded");
process.stdin.on("end", () => process.exit(0));
process.stdin.resume();
process.stdout.write("ready\\n");
`,
    );
    return { marker, env: { COMPUERTA_QUEMADOR: script } };
  };

  /** A PR with a vitest test and a node:test one that fail only if the mark is there. */
  const prFailingUnderLoad = (marker) =>
    buildPr((r) => {
      write(r, "packages/one/src/zero.ts", "export const ZERO = 0;\n");
      write(
        r,
        "packages/one/src/load.test.ts",
        `import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { ZERO } from "./zero";

it("only without load", () => {
  expect(existsSync(${JSON.stringify(marker)})).toBe(ZERO === 1);
});
`,
      );
      write(
        r,
        "scripts/load.test.mjs",
        `import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

test("a node one only without load", () => {
  readFileSync(new URL("../packages/one/src/zero.ts", import.meta.url));
  assert.equal(existsSync(${JSON.stringify(marker)}), false);
});
`,
      );
    });

  it("the new files run again with the machine loaded: what fails only like this is declared", async () => {
    const burner = burnerWithMark();
    const repo = prFailingUnderLoad(burner.marker);
    const r = await runCommand(repo, { env: burner.env });
    red(
      r,
      /fails with the machine loaded: packages\/one\/src\/load\.test\.ts :: only without load/,
    );
    assert.match(
      r.output,
      /fails with the machine loaded: scripts\/load\.test\.mjs :: a node one only without load/,
    );
    assert.match(
      r.output,
      /Under load \(1 processes\): 2 of 2 files run; 2 tests fail only like this/,
    );
    const body = block(
      "falla-con-carga: packages/one/src/load.test.ts :: only without load | it is the planted defect",
      "falla-con-carga: scripts/load.test.mjs :: a node one only without load | it is the planted defect",
    );
    rmSync(burner.marker);
    green(await runCommand(repo, { env: burner.env, body }));
    // The same declaration holds in the run where both pass: it is not left "unused".
    rmSync(burner.marker);
    const withoutMark = await runCommand(repo, { body });
    green(withoutMark);
    assert.match(
      withoutMark.output,
      /Load declaration that holds even though the test passes this time/,
    );
  });

  it("if the machine cannot be loaded it is red: nothing was tested under load", async () => {
    const repo = prFailingUnderLoad(join(folder, "nunca"));
    red(
      await runCommand(repo, { env: { COMPUERTA_QUEMADOR: join(folder, "no-existe.mjs") } }),
      /Could not load the machine, so nothing was tested under load/,
    );
  });

  it("if a load process dies before the end it is red", async () => {
    const script = join(folder, `quemador-corto-${next()}.mjs`);
    writeFileSync(script, 'process.stdout.write("ready\\n");\n');
    red(
      await runCommand(prFailingUnderLoad(join(folder, "nunca")), {
        env: { COMPUERTA_QUEMADOR: script },
      }),
      /The load was not kept up to the end/,
    );
  });

  it("if under load vitest leaves no report, it is red and declaring the file does not fix it", async () => {
    // A fake vitest that leaves no report only in the run under load: the only one that requires
    // assertions and also names the file.
    const fake = join(folder, `vitest-${next()}`);
    writeFileSync(
      fake,
      `#!/bin/sh\ncase "$*" in *includeTaskLocation*) ;; *requireAssertions=true*load.test.ts*) echo broken >&2; exit 1 ;; esac\nexec "${join(ROOT, "node_modules/.bin/vitest")}" "$@"\n`,
    );
    chmodSync(fake, 0o755);
    const repo = prFailingUnderLoad(join(folder, "nunca"));
    red(
      await runCommand(repo, {
        env: { COMPUERTA_VITEST: fake },
        body: block("falla-con-carga-archivo: packages/one/src/load.test.ts | it must not help"),
      }),
      /Could not run with the machine loaded: packages\/one: vitest left no report/,
    );
  });
});
