// What went wrong in this repo and what is done since, one file per mistake in `docs/lessons/`
// (ADR 0340). This looks that each one can be used by whoever has not lived it.
//
// Usage: node scripts/check-lessons.mjs [--list]
// It goes red if a file is not named `the-rule.md`, or lacks its rule (`# Rule`), its date or one of
// its parts, or if the test that guards it is not there any more. It also goes red if it cannot
// look. With `--list` it prints one line per mistake: the rule and its file.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { calledDirectly } from "../deploy/direct-call.mjs";

const FOLDER = "docs/lessons";
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const DATE = /^Date: \d{4}-\d{2}-\d{2}$/m;
const PARTS = ["What happened", "Cause", "Since then", "Guarded by"];
const NOTHING = /^Nothing yet: \S/;

/** What a part says, up to the next blank line. Null if the part is not there or says nothing. */
function partOf(text, name) {
  const from = text.indexOf(`\n**${name}.** `);
  if (from === -1) return null;
  const said = text.slice(from + name.length + 7).split("\n\n", 1)[0];
  return said.trim() === "" ? null : said.trim();
}

/** The lessons of the repo at `root` and their problems, one line for each. */
export function reviewLessons(root) {
  const problems = [];
  const lessons = [];
  try {
    for (const name of readdirSync(join(root, FOLDER)).sort()) {
      if (name === "README.md") continue;
      const path = `${FOLDER}/${name}`;
      const bad = (what) => problems.push(`${path}:1: ${what}`);
      if (!NAME.test(name)) {
        bad("is not named `the-rule.md`");
        continue;
      }
      const text = readFileSync(join(root, path), "utf8");
      const rule = /^# (\S.*)$/.exec(text.split("\n", 1)[0])?.[1] ?? null;
      lessons.push({ path, rule });
      if (rule === null) bad("has no rule: the first line has to be `# The rule`");
      if (!DATE.test(text)) bad("has no `Date: YYYY-MM-DD`");
      for (const part of PARTS) {
        if (partOf(text, part) === null) bad(`has no **${part}.**`);
      }
      const guard = partOf(text, "Guarded by");
      if (guard === null || NOTHING.test(guard)) continue;
      const files = [...guard.matchAll(/`([^`\s]+\/[^`\s]+)`/g)].map((found) => found[1]);
      if (files.length === 0) bad("names no test, and does not say `Nothing yet:` and why");
      for (const file of files) {
        if (!existsSync(join(root, file))) bad(`its guard is not there any more: ${file}`);
      }
    }
  } catch (error) {
    problems.push(`${FOLDER}:1: the lessons could not be looked at: ${error.message}`);
  }
  if (lessons.length === 0) problems.push(`${FOLDER}:1: no lesson was found`);
  return { lessons, problems };
}

export const listLessons = (lessons) =>
  lessons.map(({ rule, path }) => `- ${rule} (${path})`).join("\n");

if (calledDirectly(import.meta.url)) {
  const { lessons, problems } = reviewLessons(process.cwd());
  if (process.argv.includes("--list")) console.log(listLessons(lessons));
  if (problems.length > 0) {
    console.error(`The lessons of ${FOLDER} have problems:`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  if (!process.argv.includes("--list")) console.log(`Lessons in order: ${lessons.length} files.`);
}
