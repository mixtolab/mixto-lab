// The decisions in `docs/adr/` are their own index: no table of them is stored (class K6c, ADR 0140
// and ADR 0328). This looks that each file can be listed on its own.
//
// Usage: node scripts/check-adr-index.mjs [--list]
// It goes red if a file is not named `NNNN-topic.md`, two files carry the same number, a decision
// lacks its title (`# NNNN. Title`), date or status, a link to another decision points at no file, or
// `README.md` carries rows of decisions again. It also goes red if it cannot look (K14). With
// `--list` it prints the table of decisions.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { calledDirectly } from "../deploy/direct-call.mjs";

const FOLDER = "docs/adr";
const README = `${FOLDER}/README.md`;
const NAME = /^(\d{4})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
// Decisions already write the number with a dot or with a middle dot.
const TITLE = /^# (\d{4})(?:\.| ·) +(\S.*)$/;
const DATE = /^(?:- )?Date: +(\d{4}-\d{2}-\d{2}|\d{1,2}-[A-Z][a-z]{2}-\d{4})\b/m;
const STATUS = /\b(?:Status|State): +\S/;
const PHASE = /^Phase and task: +(\S.*)$/m;
const INDEX_ROW = /^\s*\|?\s*\[?\d{4}\b[^|]*\|/;
const LINK = /\]\(\s*<?([^)\s>]+)/g;

/** The text with its code blocks and code spans blanked, keeping the lines where they were. */
function withoutCode(text) {
  const blank = (code) => code.replace(/[^\n]/g, " ");
  return text.replace(/^ *```[\s\S]*?^ *```/gm, blank).replace(/`[^`\n]*`/g, blank);
}

/** What a decision says of itself. What it lacks is null. The date and status are above its parts. */
function readDecision(text) {
  const [first] = text.split("\n", 1);
  const title = TITLE.exec(first.trimEnd());
  const head = text.split(/^## /m, 1)[0];
  return {
    titleNumber: title?.[1] ?? null,
    title: title?.[2] ?? null,
    date: DATE.exec(head)?.[1] ?? null,
    hasStatus: STATUS.test(head),
    phase: PHASE.exec(head)?.[1] ?? null,
  };
}

/** The links of a decision to other decisions that lead to no file, with their line. */
function brokenLinks(root, text) {
  const broken = [];
  withoutCode(text)
    .split("\n")
    .forEach((line, i) => {
      for (const [, link] of line.matchAll(LINK)) {
        const target = link.split("#")[0];
        if (/^[a-z]+:/i.test(target) || !NAME.test(posix.basename(target))) continue;
        const path = target.startsWith("/") ? target.slice(1) : posix.join(FOLDER, target);
        if (!existsSync(join(root, path))) broken.push({ line: i + 1, link });
      }
    });
  return broken;
}

/** The decisions of the repo at `root` and their problems, one line for each. */
export function reviewAdrIndex(root) {
  const problems = [];
  const decisions = [];
  const byNumber = new Map();
  try {
    for (const name of readdirSync(join(root, FOLDER)).sort()) {
      if (name === "README.md") continue;
      const path = `${FOLDER}/${name}`;
      const number = NAME.exec(name)?.[1];
      if (number === undefined) {
        problems.push(`${path}:1: is not named \`NNNN-topic.md\``);
        continue;
      }
      if (byNumber.has(number)) {
        problems.push(
          `${path}:1: two decisions use the number ${number}: this one and ${byNumber.get(number)}. ` +
            "Give the one that is not in main yet the next free number, in its name, heading and links",
        );
      } else {
        byNumber.set(number, name);
      }
      const text = readFileSync(join(root, path), "utf8");
      const decision = readDecision(text);
      decisions.push({ number, name, ...decision });
      if (decision.title === null) {
        problems.push(`${path}:1: has no title: the first line has to be \`# ${number}. Title\``);
      } else if (decision.titleNumber !== number) {
        problems.push(`${path}:1: its heading says ${decision.titleNumber}, its name ${number}`);
      }
      if (decision.date === null) problems.push(`${path}:1: has no \`Date: YYYY-MM-DD\``);
      if (!decision.hasStatus) problems.push(`${path}:1: has no \`Status:\``);
      for (const { line, link } of brokenLinks(root, text)) {
        problems.push(`${path}:${line}: links to a decision that does not exist: ${link}`);
      }
    }
    readFileSync(join(root, README), "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (INDEX_ROW.test(line)) {
          problems.push(
            `${README}:${i + 1}: remove this row: no index of decisions is kept (ADR 0328)`,
          );
        }
      });
  } catch (error) {
    problems.push(`${FOLDER}:1: the decisions could not be looked at: ${error.message}`);
  }
  if (decisions.length === 0) problems.push(`${FOLDER}:1: no ADR was found`);
  return { files: decisions.length, decisions, problems };
}

/** The table of decisions, made from the files. */
export function listDecisions(decisions) {
  const cell = (text) => (text ?? "").replaceAll("|", "\\|");
  return [
    "| No. | Decision | Date | Phase and task |",
    "| --- | --- | --- | --- |",
    ...decisions.map(
      (d) => `| ${d.number} | ${cell(d.title)} | ${cell(d.date)} | ${cell(d.phase)} |`,
    ),
  ].join("\n");
}

if (calledDirectly(import.meta.url)) {
  const { files, decisions, problems } = reviewAdrIndex(process.cwd());
  if (process.argv.includes("--list")) console.log(listDecisions(decisions));
  if (problems.length > 0) {
    console.error(`The decisions of ${FOLDER} have problems:`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  if (!process.argv.includes("--list")) console.log(`Decisions in order: ${files} files.`);
}
