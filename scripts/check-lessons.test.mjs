import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { listLessons, reviewLessons } from "./check-lessons.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const folders = [];
after(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

/** The problems of a made-up repo with these files (relative path → text). */
function review(files) {
  const root = mkdtempSync(join(tmpdir(), "mixto-lessons-"));
  folders.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return reviewLessons(root);
}

const PATH = "docs/lessons/water-the-plants.md";
const GUARD = { "garden/plants.test.ts": "" };
const lesson = (change = (text) => text) => ({
  ...GUARD,
  [PATH]: change(`# Water the plants before leaving

Date: 2026-01-02

**What happened.** They were dry.

**Cause.** Nobody was told.

**Since then.** Whoever leaves last
waters them.

**Guarded by.** \`garden/plants.test.ts\`, that fails with dry ones.
`),
});

test("the lessons of the repo are in order, and they were looked at", () => {
  const { lessons, problems } = reviewLessons(ROOT);
  assert.deepEqual(problems, []);
  assert.ok(lessons.length > 0);
});

test("a whole lesson flags nothing, and is listed by its rule", () => {
  const { lessons, problems } = review(lesson());
  assert.deepEqual(problems, []);
  assert.equal(listLessons(lessons), `- Water the plants before leaving (${PATH})`);
});

test("each part that is missing or says nothing is flagged", () => {
  const cases = [
    [/^# .*/, "", "has no rule"],
    [/^Date: .*$/m, "Date: yesterday", "has no `Date"],
    ["**Cause.** Nobody was told.", "", "has no **Cause.**"],
    ["**Cause.** Nobody was told.", "**Cause.** ", "has no **Cause.**"],
    [/\*\*Guarded by[\s\S]*/, "", "has no **Guarded by.**"],
  ];
  for (const [from, to, problem] of cases) {
    const { problems } = review(lesson((text) => text.replace(from, to)));
    assert.equal(problems.length, 1, `${problem}: ${problems.join()}`);
    assert.ok(problems[0].includes(problem), problems[0]);
  }
});

test("a guard that is gone is flagged, and one that never was has to say why", () => {
  const gone = review(lesson((text) => text.replace("plants.test", "trees.test")));
  assert.deepEqual(gone.problems, [
    `${PATH}:1: its guard is not there any more: garden/trees.test.ts`,
  ]);
  const guardedBy = (said) =>
    review(lesson((text) => text.replace(/(Guarded by\.\*\*) [\s\S]*/, `$1 ${said}\n`))).problems;
  assert.equal(guardedBy("We are careful now.").length, 1);
  assert.equal(guardedBy("Nothing yet: ").length, 1);
  assert.deepEqual(guardedBy("Nothing yet: it depends on the weather."), []);
});

test("without lessons, or without the folder, it goes red", () => {
  assert.equal(review({ "docs/lessons/README.md": "# Lessons\n" }).problems.length, 1);
  assert.ok(review({}).problems.length > 0);
  assert.equal(review({ ...lesson(), "docs/lessons/Two words.md": "" }).problems.length, 1);
});
