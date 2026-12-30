// The tests run on several machines at once (ADR 0301). What this file watches is that nothing is
// left out on the way: the parts add up to `pnpm test`, and `Pruebas`, the check that main requires,
// is green only if all of them are.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TURBO = join(ROOT, "node_modules", ".bin", "turbo");
const ci = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");

/** The text of one job, up to the next one. */
function job(name) {
  const start = ci.indexOf(`\n  ${name}:\n`);
  assert.ok(start > 0, `ci.yml has no job ${name}`);
  const next = ci.slice(start + 1).search(/\n {2}[\w-]+:\n/);
  return next < 0 ? ci.slice(start) : ci.slice(start, start + 1 + next);
}

/** It always runs, except on a push to main whose code already passed (ADR 0310). */
const ALWAYS = /^ {4}if: \$\{\{ always\(\) && needs\.reviewed\.outputs\.same != 'yes' \}\}$/m;

/** The script of the only `run: |` of a job. */
const scriptOf = (text) =>
  text
    .slice(text.indexOf("        run: |\n") + "        run: |\n".length)
    .split("\n")
    .map((line) => line.trim())
    .join("\n");

const commands = [...job("suite").matchAll(/^ {12}command: (.+)$/gm)].map((m) => m[1]);

/** The packages whose tests a turbo command runs. */
function packagesOf(args) {
  const out = execFileSync(TURBO, ["run", "test", ...args, "--dry=json"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, TURBO_TELEMETRY_DISABLED: "1" },
  });
  return JSON.parse(out.slice(out.indexOf("{")))
    .tasks.filter((t) => t.task === "test" && t.command !== "<NONEXISTENT>")
    .map((t) => t.package);
}

describe("the parts of the suite add up to `pnpm test`", () => {
  it("each package runs in exactly one part", () => {
    assert.ok(existsSync(TURBO), "turbo is missing: run `pnpm install` before this test");
    const start = "pnpm exec turbo run test --only ";
    const turbo = commands.filter((c) => c.includes("turbo"));
    // What goes after ` -- ` is for vitest: the slices of one package, which have to be all of them.
    const slices = new Map();
    for (const command of turbo) {
      assert.ok(command.startsWith(start), command);
      const [filters, slice = "--shard=1/1", ...rest] = command.slice(start.length).split(" -- ");
      assert.deepEqual(rest, []);
      slices.set(filters, [...(slices.get(filters) ?? []), slice]);
    }
    for (const [filters, found] of slices) {
      const expected = found.map((_, i) => `--shard=${i + 1}/${found.length}`);
      assert.deepEqual(found, expected, filters);
    }
    const parts = [...slices.keys()].flatMap((filters) =>
      packagesOf(["--only", ...filters.split(" ")]),
    );
    const all = packagesOf([]);
    assert.ok(all.length > 20, "turbo listed too few packages");
    assert.deepEqual(parts.sort(), all.sort());
  });

  it("the script tests are the same ones that `pnpm test` runs", () => {
    const { test } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts;
    const scripts = test.split(" && ")[0];
    assert.equal(test, `${scripts} && turbo run test`);
    const files = scripts.slice("node --test ".length);
    assert.equal(scripts, `node --test ${files}`);
    const found = commands.filter((c) => c.startsWith("node --test "));
    assert.ok(found.length > 1);
    // The conformance suite goes after one of them, whichever has less to do.
    assert.deepEqual(
      found.map((c) => c.replace(/ && pnpm conformance:connectors$/, "")),
      found.map((_, i) => `node --test --test-shard=${i + 1}/${found.length} ${files}`),
    );
    assert.equal(commands.filter((c) => c.includes("conformance:connectors")).length, 1);
  });

  it("there is no part of another kind, and `Tipos` checks the types that `--only` leaves out", () => {
    for (const command of commands) assert.match(command, /^(pnpm exec turbo run|node --test) /);
    assert.match(job("typecheck"), /^ {6}- run: pnpm typecheck$/m);
    const { typecheck } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts;
    assert.equal(typecheck, "turbo run typecheck");
  });
});

describe("the walks run in parts", () => {
  it("each machine takes its share out of as many as there are", () => {
    const text = job("flows-part");
    const parts = JSON.parse(/^ {8}part: (\[.+\])$/m.exec(text)?.[1] ?? "[]");
    assert.ok(parts.length > 1);
    assert.deepEqual(
      parts,
      parts.map((_, i) => i + 1),
    );
    assert.match(
      text,
      /run: pnpm --filter @mixto\/web test:e2e --shard=\$\{\{ matrix\.part \}\}\/\$\{\{ strategy\.job-total \}\}$/m,
    );
  });

  it("`Flujos` waits for all of them and is green only if they are", () => {
    const text = job("flows");
    assert.match(text, /^ {4}name: Flujos$/m);
    assert.match(text, /^ {4}needs: \[reviewed, flows-part\]$/m);
    assert.match(text, ALWAYS);
    const run = (FLOWS) =>
      spawnSync("bash", ["-e", "-c", scriptOf(text)], { env: { PATH: process.env.PATH, FLOWS } })
        .status;
    assert.equal(run("success"), 0);
    for (const result of ["failure", "cancelled", "skipped", ""]) {
      assert.notEqual(run(result), 0, result);
    }
  });
});

describe("`Pruebas` is green only if everything is", () => {
  const text = job("test");
  const script = scriptOf(text);
  const run = (env) =>
    spawnSync("bash", ["-e", "-c", script], { env: { PATH: process.env.PATH, ...env } }).status;
  const green = {
    SUITE: "success",
    GATE_PART: "success",
    GATE: "success",
    GATE_EXPECTED: "success",
  };

  it("it waits for all of them, and always runs", () => {
    assert.match(text, /^ {4}name: Pruebas$/m);
    assert.match(text, /^ {4}needs: \[reviewed, suite, gate-part, gate\]$/m);
    assert.match(text, ALWAYS);
  });

  it("anything that is not green makes it red", () => {
    assert.equal(run(green), 0);
    for (const name of ["SUITE", "GATE_PART", "GATE"]) {
      for (const result of ["failure", "cancelled", "skipped", ""]) {
        assert.notEqual(run({ ...green, [name]: result }), 0, `${name}=${result}`);
      }
    }
  });

  it("on a push to main the gate does not run, and the suite still counts", () => {
    const push = { ...green, GATE_PART: "skipped", GATE: "skipped", GATE_EXPECTED: "skipped" };
    assert.equal(run(push), 0);
    assert.notEqual(run({ ...push, SUITE: "failure" }), 0);
  });
});

// ADR 0310: what enters main with the code that a pull request already tested is not tested again.
describe("which jobs run", () => {
  const names = [...ci.slice(ci.indexOf("\njobs:\n")).matchAll(/^ {2}([\w-]+):$/gm)].map(
    (m) => m[1],
  );
  const conditionOf = (name) => {
    const text = job(name);
    const folded = /^ {4}if: >-\n((?: {6}.+\n)+)/m.exec(text)?.[1].replace(/\s+/g, " ");
    return (folded ?? /^ {4}if: (.+)$/m.exec(text)?.[1] ?? "").trim().replace(/^\$\{\{|\}\}$/g, "");
  };

  /** The jobs whose condition holds. `same` is what `reviewed` answered; `ended`, how some others ended. */
  const running = ({ event, same, ended = {} }) =>
    names.filter((name) => {
      const condition = conditionOf(name);
      if (!condition) return true;
      // The names of the jobs carry dashes, which JavaScript would read as a subtraction.
      return runInNewContext(condition.replace(/needs\.([\w-]+)/g, 'needs["$1"]'), {
        always: () => true,
        cancelled: () => false,
        github: { event_name: event },
        needs: {
          ...Object.fromEntries(names.map((n) => [n, { result: ended[n] ?? "success" }])),
          reviewed: { outputs: { same } },
        },
      });
    });

  it("on a pull request, all of them: there `reviewed` never answers", () => {
    assert.deepEqual(
      running({ event: "pull_request" }),
      names.filter((n) => n !== "reviewed"),
    );
  });

  it("on main, all but the ones that judge a pull request", () => {
    const judges = ["gate-part", "gate", "tested"];
    // `gate` has no condition: it is skipped because `gate-part`, which it needs, is.
    const expected = names.filter((n) => !judges.includes(n) || n === "gate");
    for (const same of ["no", "", undefined]) {
      assert.deepEqual(running({ event: "push", same }), expected, `same=${same}`);
    }
  });

  it("on main with code that already passed, only what main looks at differently", () => {
    assert.deepEqual(running({ event: "push", same: "yes" }), [
      "reviewed",
      "agnostic",
      "gate",
      "migrations",
    ]);
    // It carries only what main looks at differently: no step of it depends on the answer.
    assert.deepEqual(
      [...job("agnostic").matchAll(/^ {6}- run: (.+)$/gm)].map((m) => m[1]),
      ["node scripts/check-agnostic.mjs", 'node scripts/check-commits.mjs "$DESDE" "$HASTA"'],
    );
  });

  it("who asks for the answer waits for it", () => {
    const asking = names.filter((name) => conditionOf(name).includes("needs.reviewed"));
    assert.ok(asking.includes("suite") && asking.includes("flows-part"));
    for (const name of asking) {
      assert.match(job(name), /^ {4}needs: (reviewed$|\[reviewed, )/m, name);
    }
  });

  it("the proof waits for every other job, and exists only if all are green", () => {
    const needs = /^ {4}needs:\n((?: {6}- .+\n)+)/m.exec(job("tested"))?.[1] ?? "";
    const others = names.filter((n) => n !== "reviewed" && n !== "tested");
    assert.deepEqual(
      [...needs.matchAll(/- (.+)/g)].map((m) => m[1]),
      others,
    );
    for (const name of others) {
      for (const result of ["failure", "cancelled", "skipped"]) {
        const ran = running({ event: "pull_request", ended: { [name]: result } });
        assert.ok(!ran.includes("tested"), `${name}=${result}`);
      }
    }
    // In the condition of a job, GitHub counts in `needs.*` the jobs that come before those of the list.
    assert.doesNotMatch(ci, /^ {4,6}(if:|&&).*needs\.\*/m);
  });

  it("the proof has the name that is looked for", async () => {
    const { proofOf } = await import("./already-reviewed.mjs");
    assert.match(job("tested"), /^ {10}name: tested-\$\{\{ steps\.tree\.outputs\.name \}\}$/m);
    assert.equal(proofOf("x"), "tested-x");
  });
});
