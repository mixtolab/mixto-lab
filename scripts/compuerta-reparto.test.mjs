// The pieces of the split of the test gate (ADR 0301). The gate in parts, from start to end, is
// tested in `compuerta.test.mjs`.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { BaseSequencer } from "vitest/node";
import {
  assign,
  createSplit,
  filesOfSlice,
  joinSlices,
  weightOfPackage,
} from "./compuerta/reparto.mjs";

let folder;
before(() => {
  folder = mkdtempSync(join(tmpdir(), "compuerta-reparto-"));
});
after(() => rmSync(folder, { recursive: true, force: true }));

const REVISIONS = { main: "a", tip: "b" };
const units = [
  { key: "large", weight: 50 },
  { key: "x", weight: 10 },
  { key: "y", weight: 10 },
  { key: "z", weight: 30 },
];
const empty = () => "nothing";
const withRuns = (ran) =>
  units.map((u) => ({
    ...u,
    start: async () => {
      ran.push(u.key);
      return { from: u.key };
    },
  }));

describe("how the work is handed out", () => {
  it("the heaviest goes first and the load is even, also from one phase to the next", () => {
    const loads = [0, 0];
    assert.deepEqual(assign(units, loads), [0, 1, 1, 1]);
    assert.deepEqual(loads, [50, 50]);
    assign([{ key: "a", weight: 5 }], loads);
    assert.deepEqual(assign([{ key: "b", weight: 1 }], loads), [1]);
  });

  it("each unit runs in exactly one part, and joining returns them in order", async () => {
    const target = join(folder, "all");
    const ran = [];
    for (const k of [1, 2, 3]) {
      const split = createSplit({ parte: `${k}/3`, "dejar-en": target }, REVISIONS);
      assert.equal(split.isPart, true);
      await split.run("P", withRuns(ran), { maximum: 1, empty });
    }
    assert.deepEqual(ran.sort(), units.map((u) => u.key).sort());
    const joined = createSplit({ juntar: target }, REVISIONS);
    assert.equal(joined.slices, 6);
    const read = await joined.run("P", withRuns(ran), { maximum: 1, empty });
    assert.deepEqual(
      read.map((r) => r.from),
      units.map((u) => u.key),
    );
    assert.equal(ran.length, units.length, "joining ran something again");
  });

  it("what each machine says of itself is read from all of them", async () => {
    const target = join(folder, "machines");
    for (const k of [1, 2]) {
      const split = createSplit({ parte: `${k}/2`, "dejar-en": target }, REVISIONS);
      split.leave("machine", { number: k });
    }
    const joined = createSplit({ juntar: target }, REVISIONS);
    assert.deepEqual(joined.fromEachPart("machine"), [{ number: 1 }, { number: 2 }]);
    assert.throws(() => joined.fromEachPart("other"), /No part left the result of part 1\/2/);
  });

  it("without parts, everything runs here", async () => {
    const ran = [];
    const split = createSplit({}, REVISIONS);
    assert.deepEqual([split.isPart, split.slices], [false, 1]);
    await split.run("P", withRuns(ran), { maximum: 2, empty });
    assert.equal(ran.length, units.length);
  });
});

describe("work set aside before its turn", () => {
  const long = [{ key: "long", weight: 60 }];
  /** What each part runs, with the long unit in the last phase. */
  const partsOf = async (target, plan) => {
    const ran = [];
    for (const k of [1, 2]) {
      const mine = [];
      const split = createSplit({ parte: `${k}/2`, "dejar-en": join(folder, target) }, REVISIONS);
      const start = (key) => async () => mine.push(key);
      if (plan) split.plan("late", long);
      for (const [phase, all] of [
        ["early", units],
        ["late", long],
      ]) {
        const withStart = all.map((u) => ({ ...u, start: start(u.key) }));
        await split.run(phase, withStart, { maximum: 1, empty });
      }
      ran.push(mine.sort());
    }
    return ran;
  };

  it("the other units make up for it, and it still runs once", async () => {
    // Without it, one part takes 110 of the 160 seconds; with it, each takes 80.
    assert.deepEqual(await partsOf("late", false), [
      ["large", "long"],
      ["x", "y", "z"],
    ]);
    assert.deepEqual(await partsOf("planned", true), [
      ["long", "x", "y"],
      ["large", "z"],
    ]);
  });

  it("who runs everything, or joins the parts, has nothing to set aside", () => {
    createSplit({}, REVISIONS).plan("late", long);
    createSplit({ juntar: join(folder, "planned") }, REVISIONS).plan("late", long);
  });
});

describe("how long a run is expected to take", () => {
  const files = Array.from({ length: 23 }, (_, i) => `src/file-${i}.test.ts`);

  it("the files of a slice are those vitest gives it", async () => {
    for (const total of [1, 2, 5, 10]) {
      const all = [];
      for (let index = 1; index <= total; index += 1) {
        const config = { root: "/repo/apps/web", shard: { index, count: total } };
        const given = await new BaseSequencer({ config }).shard(
          files.map((file) => ({ moduleId: `/repo/apps/web/${file}` })),
        );
        const mine = filesOfSlice(files, index, total);
        assert.deepEqual(
          mine,
          given.map((spec) => spec.moduleId.slice("/repo/apps/web/".length)),
        );
        all.push(...mine);
      }
      assert.deepEqual(all.sort(), [...files].sort());
    }
  });

  it("a slow file makes its slice long, and only that one", () => {
    const slow = "src/server/query-pushdown-mysql.test.ts";
    const withSlow = [...files, slow];
    const weights = [1, 2, 3, 4].map((i) => ({
      hasIt: filesOfSlice(withSlow, i, 4).includes(slow),
      weight: weightOfPackage("apps/web", withSlow, i, 4),
    }));
    assert.equal(weights.filter((w) => w.hasIt).length, 1);
    for (const { hasIt, weight } of weights) {
      assert.ok(hasIt ? weight > 100 : weight < 20, `${hasIt} ${weight}`);
    }
  });

  it("a package nobody measured, or with no files, weighs something", () => {
    assert.ok(weightOfPackage("packages/new", files) > 1);
    assert.ok(weightOfPackage("packages/new", []) >= 1);
  });
});

describe("what a part leaves", () => {
  it("sets and output files travel", async () => {
    const output = join(folder, "run.salida.txt");
    writeFileSync(output, "what it said");
    const target = join(folder, "files");
    const part = createSplit({ parte: "1/1", "dejar-en": target }, REVISIONS);
    const unit = {
      key: "packages/one",
      weight: 1,
      start: async () => ({ ids: new Set(["t"]), outputs: [output] }),
    };
    await part.run("P", [unit], { maximum: 1, empty });
    rmSync(output);
    const [read] = await createSplit({ juntar: target }, REVISIONS).run("P", [unit], {});
    assert.ok(read.ids.has("t"));
    assert.equal(readFileSync(read.outputs[0], "utf8"), "what it said");
    assert.ok(existsSync(read.outputs[0]));
  });

  it("a missing result, or one from other revisions, is an error", async () => {
    const target = join(folder, "missing");
    const part = createSplit({ parte: "1/2", "dejar-en": target }, REVISIONS);
    await part.run("P", withRuns([]), { maximum: 1, empty });
    const join1 = createSplit({ juntar: target }, REVISIONS);
    await assert.rejects(join1.run("P", withRuns([]), {}), /No part left the result of x/);
    const other = createSplit({ juntar: target }, { main: "a", tip: "other" });
    await assert.rejects(other.run("P", [units[0]], {}), /is from another run/);
    assert.throws(
      () => createSplit({ juntar: join(folder, "none") }, REVISIONS),
      /There are no parts/,
    );
  });

  it("the options that do not go together are an error", () => {
    for (const parte of ["0/3", "4/3", "x", "1"]) {
      assert.throws(() => createSplit({ parte, "dejar-en": folder }, REVISIONS), /k\/n/);
    }
    assert.throws(() => createSplit({ parte: "1/2" }, REVISIONS), /always go together/);
    assert.throws(() => createSplit({ "dejar-en": folder }, REVISIONS), /always go together/);
    assert.throws(
      () => createSplit({ parte: "1/2", "dejar-en": folder, juntar: folder }, REVISIONS),
      /do not go together/,
    );
  });
});

describe("a package cut in slices reads as one", () => {
  const run = (extra) => ({
    tests: [],
    failedFiles: [],
    switchedOff: [],
    outputs: [],
    problem: null,
    ...extra,
  });

  it("adds what each slice ran", () => {
    const joined = joinSlices([run({ tests: ["a"] }), run({ tests: ["b"], outputs: ["s"] })]);
    assert.deepEqual(joined, run({ tests: ["a", "b"], outputs: ["s"] }));
  });

  it("the problem of one slice is a problem of the package", () => {
    const joined = joinSlices([
      run({ tests: ["a"] }),
      run({ problem: "it died", withoutReport: true }),
      run({ notFinished: { pkg: "p" } }),
    ]);
    assert.equal(joined.problem, "it died");
    assert.equal(joined.withoutReport, true);
    assert.deepEqual(joined.notFinished, { pkg: "p" });
  });
});
