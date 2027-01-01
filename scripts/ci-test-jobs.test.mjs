// The tests run on several machines at once (ADR 0301). What this file watches is that nothing is
// left out on the way: the parts add up to `pnpm test`, and `Pruebas`, the check that main requires,
// is green only if all of them are.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, matchesGlob } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { packagesWithVitest } from "./compuerta/ejecutar.mjs";
import { isNodeTest } from "./compuerta/lado-de-pruebas.mjs";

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

/**
 * It runs whatever the jobs before it answered, except on a push to main whose code already passed
 * (ADR 0310) and in a run that was cancelled (ADR 0357).
 */
const ALWAYS = /^ {4}if: \$\{\{ !cancelled\(\) && needs\.reviewed\.outputs\.same != 'yes' \}\}$/m;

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

// On a pull request and in the queue the suite does not run (ADR 0357): these hold what makes the gate
// run the same tests.
describe("the gate runs everything that the suite would", () => {
  const manifestOf = (folder) =>
    JSON.parse(readFileSync(join(ROOT, folder, "package.json"), "utf8"));

  it("the gate finds every package that `pnpm test` tests", () => {
    assert.deepEqual(
      packagesWithVitest(ROOT)
        .map((folder) => manifestOf(folder).name)
        .sort(),
      packagesOf([]).sort(),
    );
  });

  // The gate takes the steps before vitest from the script, and runs vitest on its own: an option
  // said there would be lost.
  it("no package says to vitest, nor around it, something the gate would not do", () => {
    for (const folder of packagesWithVitest(ROOT)) {
      const { scripts } = manifestOf(folder);
      assert.match(
        scripts.test,
        /^(node [\w./-]+( [\w./-]+)* && )*vitest run( --passWithNoTests)?$/,
        folder,
      );
      assert.deepEqual([scripts.pretest, scripts.posttest], [undefined, undefined], folder);
    }
  });

  it("the gate takes as script tests the same files as `pnpm test`", () => {
    const { test } = manifestOf(".").scripts;
    const globs = test.split(" && ")[0].slice("node --test ".length).split(" ");
    const tracked = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n");
    const run = tracked.filter((file) => globs.some((glob) => matchesGlob(file, glob)));
    assert.ok(run.length > 20);
    assert.deepEqual(run, tracked.filter(isNodeTest));
  });

  it("the conformance command still runs on every pull request", () => {
    const step = job("gate-part")
      .split(/^ {6}- /m)
      .find((s) => /run: pnpm conformance:connectors$/m.test(s));
    assert.ok(step, "no step of the gate runs it");
    const only = Number(/^ {8}if: matrix\.part == (\d+)$/m.exec(step)?.[1]);
    const parts = JSON.parse(/^ {8}part: (\[.+\])$/m.exec(job("gate-part"))?.[1] ?? "[]");
    assert.ok(parts.includes(only), `there is no part ${only}`);
  });

  it("is red, not skipped, on a base that has no gate", () => {
    const step = job("test")
      .split(/^ {6}- /m)
      .find((s) => s.startsWith("name: Test gate"));
    const script = /^ {8}run: \|\n((?:(?: {10}.*)?\n?)+)/m.exec(step)?.[1].replace(/^ {10}/gm, "");
    const folder = mkdtempSync(join(tmpdir(), "no-gate-"));
    try {
      writeFileSync(join(folder, "git"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      const { status } = spawnSync("bash", ["-e", "-c", script], {
        env: { PATH: `${folder}:${process.env.PATH}`, PR_BASE: "B", RUNNER_TEMP: folder },
      });
      assert.equal(status, 1);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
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

  /** The steps of the job, each with the text that follows its `- `. */
  const steps = () =>
    job("flows-part")
      .split(/^ {6}- /m)
      .slice(1);

  it("a change that cannot affect them installs and runs nothing", () => {
    const all = steps();
    const decision = all.findIndex((step) => /^ {8}id: decide$/m.test(step));
    assert.ok(decision > 0, "there is no decision after the checkout");
    assert.match(all[0], /fetch-depth: 0/);
    for (const step of all.slice(decision + 1)) {
      // The report of a failure is kept by whoever failed.
      if (step.startsWith("name: Keep the report")) continue;
      assert.match(step, /^ {8}if: steps\.decide\.outputs\.run == 'yes'$/m, step.split("\n")[0]);
    }
  });

  /** What the decision writes, with a `node` that answers what it is told. */
  function decided({ base, answer }) {
    const step = steps().find((s) => /^ {8}id: decide$/m.test(s));
    const script = /^ {8}run: \|\n((?:(?: {10}.*)?\n?)+)/m.exec(step)?.[1].replace(/^ {10}/gm, "");
    const folder = mkdtempSync(join(tmpdir(), "walks-"));
    try {
      writeFileSync(join(folder, "node"), `#!/bin/sh\n${answer}\n`, { mode: 0o755 });
      const output = join(folder, "output");
      const { status } = spawnSync("bash", ["-e", "-c", script], {
        env: {
          PATH: `${folder}:${process.env.PATH}`,
          GITHUB_OUTPUT: output,
          PR_BASE: base,
          PR_HEAD: "H",
        },
      });
      assert.equal(status, 0);
      return readFileSync(output, "utf8").trim();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }

  it("only an exact `no` about a pull request leaves them out", () => {
    assert.equal(decided({ base: "B", answer: "echo no" }), "run=no");
    for (const answer of ["echo yes", "echo nope", "true", "exit 1", "echo no; echo no"]) {
      assert.equal(decided({ base: "B", answer }), "run=yes", answer);
    }
    // A push to main carries no base: they run, whatever would be answered.
    assert.equal(decided({ base: "", answer: "echo no" }), "run=yes");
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
  // Its first step judges the jobs before it; what comes after joins the gate.
  const script = /^ {8}run: \|\n((?:(?: {10}.*)?\n)+)/m.exec(text)?.[1].replace(/^ {10}/gm, "");
  const run = (env) =>
    spawnSync("bash", ["-e", "-c", script], { env: { PATH: process.env.PATH, ...env } }).status;
  /** A pull request and the queue: the gate runs the tests and the suite does not (ADR 0357). */
  const green = {
    SUITE: "skipped",
    SUITE_EXPECTED: "skipped",
    GATE_PART: "success",
    GATE_EXPECTED: "success",
  };

  it("it waits for all of them, and always runs", () => {
    assert.match(text, /^ {4}name: Pruebas$/m);
    assert.match(text, /^ {4}needs: \[reviewed, suite, gate-part\]$/m);
    assert.match(text, ALWAYS);
  });

  it("anything that is not green makes it red", () => {
    assert.equal(run(green), 0);
    for (const name of ["SUITE", "GATE_PART"]) {
      for (const result of ["failure", "cancelled", "skipped", ""]) {
        if (name === "SUITE" && result === "skipped") continue;
        assert.notEqual(run({ ...green, [name]: result }), 0, `${name}=${result}`);
      }
    }
  });

  it("on a push to main the gate does not run, and the suite still counts", () => {
    const push = {
      SUITE: "success",
      SUITE_EXPECTED: "success",
      GATE_PART: "skipped",
      GATE_EXPECTED: "skipped",
    };
    assert.equal(run(push), 0);
    for (const result of ["failure", "cancelled", "skipped", ""]) {
      assert.notEqual(run({ ...push, SUITE: result }), 0, result);
    }
  });

  it("joins the gate only where there is a pull request, and after judging the parts", () => {
    const [judge, ...join] = text.split(/^ {6}- /m).slice(1);
    assert.ok(judge.startsWith("name: Everything above has to be green"));
    // Two steps are the same as in the parts, and a push passes through them: one writes an empty
    // description and the other an empty base.
    const guarded = join.filter((step) => !/^\*(description|base)\n/.test(step));
    assert.ok(guarded.length >= 6);
    for (const step of guarded) {
      assert.match(step, /^ {8}if: github\.event_name != 'push'( && .+)?$/m, step.split("\n")[0]);
    }
    // No step goes on after a red one: none says `always()` nor `failure()`.
    assert.doesNotMatch(join.join(""), /^ {8}if: .*\b(always|failure|cancelled)\(\)/m);
  });
});

// ADR 0356: with the queue a pull request does not have to hold the latest `main`, and the base that
// comes with the event stays where `main` was when it was opened.
describe("the main a run compares with", () => {
  const script = /^ {8}run: \|\n((?:(?: {10}.*)?\n)+)/m
    .exec(job("gate-part").split("      - &base\n")[1] ?? "")?.[1]
    .replace(/^ {10}/gm, "");

  /** `main` moves after the pull request leaves it, and GitHub merges the two. */
  function repository(run) {
    const folder = mkdtempSync(join(tmpdir(), "base-"));
    const git = (...args) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], {
        cwd: folder,
        encoding: "utf8",
      }).trim();
    const commit = (message) => {
      git("commit", "-q", "--allow-empty", "-m", message);
      return git("rev-parse", "HEAD");
    };
    try {
      git("init", "-q", "-b", "main");
      const opened = commit("main when the pull request was opened");
      git("switch", "-q", "-c", "pr");
      const head = commit("the pull request");
      git("switch", "-q", "main");
      const moved = commit("what another pull request added");
      git("merge", "-q", "--no-ff", "-m", "merged by GitHub", "pr");
      return run({ folder, git, opened, head, moved });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }

  /** What the step leaves for the later ones, and how it ends. */
  function step(folder, env) {
    const written = join(folder, ".git", "env");
    writeFileSync(written, "");
    const { status } = spawnSync("bash", ["-e", "-c", script], {
      cwd: folder,
      env: { PATH: process.env.PATH, GITHUB_ENV: written, ...env },
    });
    return { status, left: readFileSync(written, "utf8").trim() };
  }

  it("on a pull request, the main it was merged into, not the one it was opened from", () => {
    repository(({ folder, head, moved }) => {
      assert.deepEqual(step(folder, { PR_HEAD: head, QUEUE_BASE: "" }), {
        status: 0,
        left: `PR_BASE=${moved}`,
      });
    });
  });

  it("is red if what was checked out is not that merge", () => {
    repository(({ folder, git, head }) => {
      git("switch", "-q", "pr");
      assert.equal(step(folder, { PR_HEAD: head, QUEUE_BASE: "" }).status, 1);
    });
  });

  it("in the queue, the base the queue says", () => {
    repository(({ folder }) => {
      assert.deepEqual(step(folder, { PR_HEAD: "", QUEUE_BASE: "Q" }), {
        status: 0,
        left: "PR_BASE=Q",
      });
    });
  });

  it("every job that compares the tree asks for it first, with the whole history", () => {
    for (const name of ["gate-part", "test", "migrations"]) {
      const text = job(name);
      assert.doesNotMatch(text, /github\.event\.pull_request\.base\.sha/, name);
      const steps = text.split(/^ {6}- /m).slice(1);
      const checkout = steps.findIndex((one) => one.startsWith("uses: actions/checkout@"));
      assert.match(steps[checkout], /fetch-depth: 0/, name);
      assert.match(steps[checkout + 1], /^(\*base|&base)\n/, name);
    }
  });
});

// ADR 0310 and 0356: code that a run already tested is not tested again, neither in the merge queue nor
// on main.
describe("which jobs run", () => {
  const names = [...ci.slice(ci.indexOf("\njobs:\n")).matchAll(/^ {2}([\w-]+):$/gm)].map(
    (m) => m[1],
  );
  const conditionOf = (name) => {
    const text = job(name);
    const folded = /^ {4}if: >-\n((?: {6}.+\n)+)/m.exec(text)?.[1].replace(/\s+/g, " ");
    return (folded ?? /^ {4}if: (.+)$/m.exec(text)?.[1] ?? "").trim().replace(/^\$\{\{|\}\}$/g, "");
  };
  const needsOf = (name) => {
    const text = job(name);
    const list = /^ {4}needs:\n((?: {6}- .+\n)+)/m.exec(text)?.[1];
    if (list) return [...list.matchAll(/- (.+)/g)].map((m) => m[1]);
    const line = /^ {4}needs: (.+)$/m.exec(text)?.[1] ?? "";
    return line.replace(/[[\]]/g, "").split(", ").filter(Boolean);
  };
  const ancestorsOf = (name) => needsOf(name).flatMap((n) => [n, ...ancestorsOf(n)]);

  /**
   * How each job ends, as GitHub decides it. `same` is what `reviewed` would answer; `ended`, how
   * some of the ones that run end.
   */
  const resultsOf = ({ event, same, ended = {}, cancelled = false }) => {
    const results = {};
    for (const name of names) {
      const condition = conditionOf(name);
      // A condition without a status function has `success()` in front, and it asks about every job
      // that came before, not only the ones in `needs`.
      const implied = !/\b(always|cancelled|success|failure)\(\)/.test(condition);
      const holds =
        (!implied || (!cancelled && ancestorsOf(name).every((n) => results[n] === "success"))) &&
        (!condition ||
          // The names of the jobs carry dashes, which JavaScript would read as a subtraction.
          runInNewContext(condition.replace(/needs\.([\w-]+)/g, 'needs["$1"]'), {
            always: () => true,
            cancelled: () => cancelled,
            github: { event_name: event },
            needs: {
              ...Object.fromEntries(names.map((n) => [n, { result: results[n] }])),
              reviewed: { outputs: { same: results.reviewed === "success" ? same : "" } },
            },
          }));
      results[name] = holds ? (ended[name] ?? "success") : "skipped";
    }
    return results;
  };
  const running = (run) => {
    const results = resultsOf(run);
    return names.filter((name) => results[name] !== "skipped");
  };

  it("every job comes after the ones it needs, which is how this file reads them", () => {
    for (const [i, name] of names.entries()) {
      for (const needed of needsOf(name))
        assert.ok(names.indexOf(needed) < i, `${name}: ${needed}`);
    }
  });

  it("on a pull request all but the suite, whose tests the gate runs, and `reviewed`", () => {
    assert.deepEqual(
      running({ event: "pull_request" }),
      names.filter((n) => n !== "reviewed" && n !== "suite"),
    );
  });

  it("in the merge queue with code not tested yet, the same ones, after asking", () => {
    for (const same of ["no", "", undefined]) {
      assert.deepEqual(
        running({ event: "merge_group", same }),
        names.filter((n) => n !== "suite"),
        `same=${same}`,
      );
    }
  });

  it("on main, all but the ones that judge a pull request", () => {
    const judges = ["gate-part", "tested"];
    for (const same of ["no", "", undefined]) {
      assert.deepEqual(
        running({ event: "push", same }),
        names.filter((n) => !judges.includes(n)),
        `same=${same}`,
      );
    }
  });

  it("on main with code that already passed, only what main looks at differently", () => {
    for (const event of ["merge_group", "push"]) {
      assert.deepEqual(running({ event, same: "yes" }), ["reviewed", "agnostic", "migrations"]);
    }
    // It carries only what does not come from the files: no step of it depends on the answer.
    assert.deepEqual(
      [...job("agnostic").matchAll(/^ {6}- run: (.+)$/gm)].map((m) => m[1]),
      [
        "node scripts/check-agnostic.mjs",
        'node scripts/check-commits.mjs "$DESDE" "$HASTA"',
        'node scripts/check-replay.mjs "$DESDE" "$HASTA"',
      ],
    );
  });

  // A job that runs in a cancelled run waits for a machine, and the next run of the pull request waits
  // for it (ADR 0357).
  it("a cancelled run leaves no job waiting for a machine", () => {
    for (const event of ["pull_request", "merge_group", "push"]) {
      assert.deepEqual(running({ event, same: "no", cancelled: true }), [], event);
    }
  });

  // The rule that protects main names these. One that does not report in the queue leaves it waiting.
  it("every check that main requires reports in the queue", () => {
    assert.match(ci, /^ {2}merge_group:\n {4}types: \[checks_requested\]$/m);
    const required = [
      "Regla de agnosticismo",
      "Lint y formato",
      "Cadena de dependencias",
      "Tipos",
      "Pruebas",
      "Build",
      "Migraciones",
      "Imagen del servidor",
      "Flujos",
    ];
    const results = resultsOf({ event: "merge_group", same: "no" });
    for (const check of required) {
      const name = names.find((n) => job(n).includes(`\n    name: ${check}\n`));
      assert.ok(name, `no job is called ${check}`);
      assert.equal(results[name], "success", check);
    }
  });

  it("who asks for the answer waits for it", () => {
    const asking = names.filter((name) => conditionOf(name).includes("needs.reviewed"));
    assert.ok(asking.includes("suite") && asking.includes("flows-part"));
    for (const name of asking) assert.ok(needsOf(name).includes("reviewed"), name);
  });

  it("the proof waits for every other job, and exists only if all are green", () => {
    const others = names.filter((n) => n !== "reviewed" && n !== "tested");
    assert.deepEqual(needsOf("tested"), others);
    for (const event of ["pull_request", "merge_group"]) {
      for (const name of others.filter((n) => n !== "suite")) {
        for (const result of ["failure", "cancelled", "skipped"]) {
          const ran = running({ event, ended: { [name]: result } });
          assert.ok(!ran.includes("tested"), `${event}: ${name}=${result}`);
        }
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

describe("each event says what is compared with what", () => {
  /** What GitHub carries in each one: `B` is the commit before, `H` the one being judged. */
  const events = {
    pull_request: {
      event_name: "pull_request",
      ref: "refs/pull/7/merge",
      sha: "M",
      event: { pull_request: { base: { sha: "B" }, head: { sha: "H" } } },
    },
    merge_group: {
      event_name: "merge_group",
      ref: "refs/heads/gh-readonly-queue/main/pr-7-abc",
      sha: "H",
      event: { merge_group: { base_sha: "B", head_sha: "H" } },
    },
    push: { event_name: "push", ref: "refs/heads/main", sha: "H", event: { before: "B" } },
  };
  /** The value of an expression of the workflow. What the event does not carry is empty. */
  const evaluated = (expression, github) =>
    runInNewContext(expression.replace(/(?<=\bgithub(?:\.\w+)*)\./g, "?."), { github }) ?? "";
  /** Every value a variable takes in the steps of a job, with each event. */
  const valuesOf = (name, variable) => {
    const found = [...job(name).matchAll(new RegExp(` ${variable}: \\$\\{\\{ (.+) \\}\\}$`, "gm"))];
    assert.ok(found.length > 0, `${name} has no ${variable}`);
    return found.map((m) =>
      Object.fromEntries(Object.entries(events).map(([key, g]) => [key, evaluated(m[1], g)])),
    );
  };

  it("the base and the head, also in the merge queue", () => {
    const base = { pull_request: "B", merge_group: "B", push: "" };
    for (const name of ["image", "flows-part"]) {
      for (const values of valuesOf(name, "PR_BASE")) assert.deepEqual(values, base, name);
    }
    for (const name of ["image", "flows-part"]) {
      assert.deepEqual(valuesOf(name, "PR_HEAD"), [
        { pull_request: "H", merge_group: "H", push: "" },
      ]);
    }
    const all = (value) => ({ pull_request: value, merge_group: value, push: value });
    assert.deepEqual(valuesOf("agnostic", "DESDE"), [all("B")]);
    assert.deepEqual(valuesOf("agnostic", "HASTA"), [all("H")]);
  });

  it("the gate is expected wherever there is a pull request to judge, and the suite elsewhere", () => {
    assert.deepEqual(valuesOf("test", "GATE_EXPECTED"), [
      { pull_request: "success", merge_group: "success", push: "skipped" },
    ]);
    assert.deepEqual(valuesOf("test", "SUITE_EXPECTED"), [
      { pull_request: "skipped", merge_group: "skipped", push: "success" },
    ]);
  });

  it("no push to main cancels the checks of the one before", () => {
    const group = /^ {2}group: ci-\$\{\{ (.+) \}\}$/m.exec(ci)?.[1] ?? "";
    assert.notEqual(
      evaluated(group, events.push),
      evaluated(group, { ...events.push, sha: "other" }),
    );
    const again = { ...events.pull_request, sha: "other" };
    assert.equal(evaluated(group, events.pull_request), evaluated(group, again));
  });
});

describe("the gate knows which pull request the queue is judging", () => {
  const text = job("gate-part");
  const step = text.slice(text.indexOf("name: The description of the pull request\n"));
  const script = /^ {8}run: \|\n((?:(?: {10}.*)?\n)+)/m.exec(step)?.[1].replace(/^ {10}/gm, "");

  /** What the step writes, with a `gh` that answers with what it was asked. */
  function describeWith(env) {
    const folder = mkdtempSync(join(tmpdir(), "description-"));
    try {
      writeFileSync(join(folder, "gh"), '#!/bin/sh\necho "asked: $2"\n', { mode: 0o755 });
      const { status } = spawnSync("bash", ["-e", "-c", script], {
        env: {
          PATH: `${folder}:${process.env.PATH}`,
          RUNNER_TEMP: folder,
          GITHUB_REPOSITORY: "o/r",
          ...env,
        },
      });
      const file = join(folder, "cuerpo.md");
      return { status, body: existsSync(file) ? readFileSync(file, "utf8") : null };
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }

  it("on a pull request the body comes with the event, as it is", () => {
    const body = "```compuerta\n$(touch nothing)\n```";
    assert.deepEqual(describeWith({ PR_CUERPO: body, GROUP_REF: "" }), { status: 0, body });
  });

  it("in the queue it asks for the pull request that the branch names", () => {
    const ref = `refs/heads/gh-readonly-queue/release/1.0/pr-123-${"a".repeat(40)}`;
    assert.deepEqual(describeWith({ PR_CUERPO: "", GROUP_REF: ref }), {
      status: 0,
      body: "asked: repos/o/r/pulls/123\n",
    });
  });

  it("is red, and writes nothing, with a branch that names none", () => {
    for (const ref of ["refs/heads/gh-readonly-queue/main/other", "refs/heads/pr-1-abc"]) {
      const found = describeWith({ PR_CUERPO: "", GROUP_REF: ref });
      assert.notEqual(found.status, 0, ref);
      assert.equal(found.body, null, ref);
    }
  });

  it("both parts of the gate use it, and no other step carries the token", () => {
    assert.match(text, /^ {6}- &description$/m);
    assert.match(job("test"), /^ {6}- \*description$/m);
    assert.equal(ci.split("GH_TOKEN:").length, 2);
  });
});
