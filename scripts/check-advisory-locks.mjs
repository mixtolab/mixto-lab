// No loose database lock (`pg_advisory_*`) in the product's code (ADR 0067).
// A loose numbered lock belongs to nobody: any session of the same database that repeats the
// number takes it, a person's query on the warehouse too (ADR 0033, ADR 0054). The turn
// of each thing that needs it goes over something only the app can name, such as a table.
//
// Usage: node scripts/check-advisory-locks.mjs
// It looks at the text of the code and SQL files of `apps/`, `packages/` and `deploy/`, not counting
// the comments (a comment that explains why one is not used is not a use). It does not look at
// tests: their gates and contention cases are built by each test. It fails if it finds
// one, except in `ALLOWED`: test support files, whose key comes from the name of
// a test database they create themselves, and which besides cannot use a written number.
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { calledDirectly } from "../deploy/direct-call.mjs";

const DIRS = ["apps", "packages", "deploy"];
const SKIP_DIRS = new Set(["node_modules", ".next", "dist", "build", ".turbo", "coverage", "out"]);
const TEST = /\.(test|spec)\.(c|m)?(t|j)sx?$/;
const CODE = /\.(c|m)?(t|j)sx?$/;
const SQL = /\.sql$/;
const ADVISORY = /\bpg_(?:try_)?advisory_\w+/g;

/**
 * Test support files that do use loose locks, with their reason. They only run on the
 * test Postgres and take the key from a database name; a key written as a number fails.
 */
export const ALLOWED = new Map([
  [
    "packages/db/src/test-database-cleanup.ts",
    "test support (ADR 0053): the key comes from the name of the test database",
  ],
  [
    "packages/db/src/test-gate.ts",
    "test support (ADR 0086): the key comes from the semaphore's name, in its own space",
  ],
]);

/** Words after which a `/` opens a regular expression and not a division. */
const BEFORE_REGEX = new Set([
  "return",
  "typeof",
  "case",
  "delete",
  "void",
  "throw",
  "in",
  "of",
  "new",
  "else",
  "do",
]);

/**
 * If a regular expression starts at `text[i]` (a `/`), returns where it ends (the index of
 * its closing `/`); if not, -1. It is decided by what comes before: after an operator, an
 * opening parenthesis or the start, it is a regular expression; after a value, it is a division. A
 * regular expression does not cross lines: if it does not close on its own, it was not one.
 */
export function regexEnd(text, i, previousText) {
  const previous = previousText.trimEnd();
  const last = previous.at(-1);
  if (last !== undefined && !"(,=:[!&|?{};+-*%<>~^".includes(last)) {
    const word = /[A-Za-z_$][\w$]*$/.exec(previous)?.[0];
    if (word === undefined || !BEFORE_REGEX.has(word)) return -1;
  }
  let inClass = false;
  for (let j = i + 1; j < text.length; j += 1) {
    const c = text[j];
    if (c === "\n") return -1;
    if (c === "\\") j += 1;
    else if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) return j;
  }
  return -1;
}

/**
 * Returns the text without its comments, with the same lines. Strings and templates are
 * left: that is where SQL travels. In SQL `--` and block ones are comments; in code, `//` and
 * block ones.
 */
export function withoutComments(text, isSql) {
  let output = "";
  let i = 0;
  const stack = []; // open braces of `${` inside templates
  let mode = "code"; // code | template
  while (i < text.length) {
    const c = text[i];
    const d = text[i + 1];
    if (mode === "template") {
      if (c === "\\") {
        output += c + (d ?? "");
        i += 2;
      } else if (c === "`") {
        output += c;
        i += 1;
        mode = "code";
      } else if (c === "$" && d === "{") {
        output += "${";
        i += 2;
        stack.push(1);
        mode = "code";
      } else {
        output += c;
        i += 1;
      }
      continue;
    }
    const opensLine = isSql ? c === "-" && d === "-" : c === "/" && d === "/";
    if (opensLine) {
      while (i < text.length && text[i] !== "\n") i += 1;
      continue;
    }
    if (!isSql && c === "/" && d !== "/" && d !== "*") {
      const end = regexEnd(text, i, output);
      if (end !== -1) {
        output += text.slice(i, end + 1);
        i = end + 1;
        continue;
      }
    }
    if (c === "/" && d === "*") {
      const end = text.indexOf("*/", i + 2);
      const until = end === -1 ? text.length : end + 2;
      for (let k = i; k < until; k += 1) if (text[k] === "\n") output += "\n";
      i = until;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) {
        if (text[j] === "\\" && !isSql) j += 1;
        else if (text[j] === "\n" && !isSql) break;
        j += 1;
      }
      output += text.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (c === "`" && !isSql) {
      output += c;
      i += 1;
      mode = "template";
      continue;
    }
    if (stack.length > 0 && !isSql) {
      if (c === "{") stack[stack.length - 1] += 1;
      if (c === "}") {
        stack[stack.length - 1] -= 1;
        if (stack[stack.length - 1] === 0) {
          stack.pop();
          output += c;
          i += 1;
          mode = "template";
          continue;
        }
      }
    }
    output += c;
    i += 1;
  }
  return output;
}

/** Is the first argument of this call a parameter (`$1`) and not a written number? */
function keyPerParameter(code, from) {
  const rest = code.slice(from).replace(/^\s*\(\s*/, "");
  return /^\$\d/.test(rest);
}

/** Uses of `pg_advisory_*` in a text, not counting comments. One line per use. */
export function usesInText(text, isSql = false) {
  const code = withoutComments(text, isSql);
  const uses = [];
  for (const m of code.matchAll(ADVISORY)) {
    const line = code.slice(0, m.index).split("\n").length;
    uses.push({
      line,
      name: m[0],
      perParameter: keyPerParameter(code, m.index + m[0].length),
    });
  }
  return uses;
}

function* files(root, dir) {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const filePath = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* files(root, filePath);
    } else if (!TEST.test(entry.name) && (CODE.test(entry.name) || SQL.test(entry.name))) {
      yield filePath;
    }
  }
}

/** Problems of the repo at `root`: each use of a loose lock outside what is allowed. */
export function lockProblems(root) {
  const problems = [];
  for (const base of DIRS) {
    let list;
    try {
      list = [...files(root, base)];
    } catch {
      continue; // the folder does not exist in this copy
    }
    for (const filePath of list) {
      const key = filePath.split(sep).join("/");
      const uses = usesInText(readFileSync(join(root, filePath), "utf8"), SQL.test(filePath));
      for (const usage of uses) {
        if (ALLOWED.has(key) && usage.perParameter) continue;
        const why = ALLOWED.has(key)
          ? "not even in a support file is the number written: pass the key as a parameter"
          : "the turn goes over something only the app names, such as a table (ADR 0067)";
        problems.push(`${key}:${usage.line}: ${usage.name}: ${why}`);
      }
    }
  }
  return problems;
}

if (calledDirectly(import.meta.url)) {
  const root = process.cwd();
  const problems = lockProblems(root);
  if (problems.length > 0) {
    console.error("Loose database locks (`pg_advisory_*`) in the product:");
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`No loose locks in ${DIRS.join(", ")}.`);
}
