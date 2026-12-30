// Every ADR in `docs/adr/` has its row in the index (`docs/adr/README.md`), and every row points at
// a file that exists (class K6c, ADR 0140).
//
// Usage: node scripts/check-adr-index.mjs
// It is compared file by file, by number: the rows carry no links. It goes red if two
// files or two rows repeat a number. It also goes red if it cannot look (K14): the folder or the
// index cannot be read, there is no table, the table is broken (cut off, with no header or with a row that is not
// understood) or in `docs/adr/` there is something that is neither `README.md` nor `NNNN-topic.md`. It does not look at the order
// of the rows.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { calledDirectly } from "../deploy/direct-call.mjs";

const FOLDER = "docs/adr";
const INDEX = `${FOLDER}/README.md`;
const NAME = /^(\d{4})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const SEPARATOR = /^\|(?:\s*:?-{3,}:?\s*\|){3}\s*$/;
const NUMBER = /^\d{4}$/;

/** The cells of a table line (`| a | b |`); `\|` is text. Null if it does not close with `|`. */
function cells(line) {
  const parts = line.trimEnd().split(/(?<!\\)\|/);
  if (parts.length < 3 || parts[0] !== "" || parts.at(-1) !== "") return null;
  return parts.slice(1, -1).map((cell) => cell.trim());
}

/** The rows of the index table (`{ number, line }`) and what could not be read from it. */
export function indexRows(text) {
  const rows = [];
  const problems = [];
  const lines = text.split("\n");
  const mark = (i, what) => problems.push(`${INDEX}:${i + 1}: ${what}`);
  const start = lines.findIndex((l) => l.startsWith("|"));
  if (start === -1) return { rows, problems: [`${INDEX}:1: there is no table of decisions`] };
  if (cells(lines[start])?.[0] !== "No." || !SEPARATOR.test(lines[start + 1] ?? "")) {
    mark(start, "the table does not start with its header (`| No. | … | … |`) and its separator");
    return { rows, problems };
  }
  let i = start + 2;
  for (; i < lines.length && lines[i].startsWith("|"); i += 1) {
    const parts = cells(lines[i]);
    if (parts?.length !== 3 || !NUMBER.test(parts[0]) || parts.slice(1).includes("")) {
      mark(i, "row not understood: it has to be `| NNNN | decision | phase and task |`");
    } else {
      rows.push({ number: parts[0], line: i + 1 });
    }
  }
  for (; i < lines.length; i += 1) {
    if (/^\s*\|/.test(lines[i]) || /^\s*\d{4}\s*\|/.test(lines[i])) {
      mark(i, "row outside the table: the table is cut off or the leading bar is missing");
    }
  }
  if (rows.length === 0) mark(start, "the table has no row that can be understood");
  return { rows, problems };
}

/** What was looked at in the repo at `root` and its problems, one line for each. */
export function reviewAdrIndex(root) {
  let names;
  let text;
  try {
    names = readdirSync(join(root, FOLDER)).sort();
    text = readFileSync(join(root, INDEX), "utf8");
  } catch (error) {
    return {
      files: 0,
      rows: 0,
      problems: [`${INDEX}:1: the index could not be looked at: ${error.message}`],
    };
  }
  const { rows, problems } = indexRows(text);
  const byNumber = new Map();
  let files = 0;
  for (const name of names) {
    if (name === "README.md") continue;
    const number = NAME.exec(name)?.[1];
    if (number === undefined) {
      problems.push(`${FOLDER}/${name}:1: is not named \`NNNN-topic.md\``);
      continue;
    }
    files += 1;
    if (byNumber.has(number)) {
      problems.push(`${FOLDER}/${name}:1: repeats the number of ${byNumber.get(number)}`);
    } else {
      byNumber.set(number, name);
    }
  }
  if (files === 0) problems.push(`${INDEX}:1: no ADR was found in ${FOLDER}`);
  const withRow = new Map();
  for (const { number, line } of rows) {
    if (withRow.has(number)) {
      problems.push(`${INDEX}:${line}: ${number} already has a row at line ${withRow.get(number)}`);
      continue;
    }
    withRow.set(number, line);
    if (!byNumber.has(number)) {
      problems.push(`${INDEX}:${line}: the row of ${number} has no file in ${FOLDER}`);
    }
  }
  for (const [number, name] of byNumber) {
    if (!withRow.has(number)) {
      problems.push(`${FOLDER}/${name}:1: has no row in ${INDEX}`);
    }
  }
  return { files, rows: rows.length, problems };
}

if (calledDirectly(import.meta.url)) {
  const { files, rows, problems } = reviewAdrIndex(process.cwd());
  if (problems.length > 0) {
    console.error(`The index of ${FOLDER} does not match its files:`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log(`ADR index up to date: ${files} files and ${rows} rows.`);
}
