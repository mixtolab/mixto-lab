// What a living guide names exists in the repo (class K6b, ADR 0140).
//
// Usage: node scripts/check-guides.mjs
// It looks at names, not sentences, in three things:
// - paths: the relative links and, inside code (`like this` or in a block), what starts with a root
//   folder (`ROOTS`). `<something>` and `*` stand for any name: at least one file has to match.
// - commands: each `pnpm <script>` written as code is a script of the root `package.json`, or of the
//   package `--filter` names; and that package exists.
// - variables: each name `LIKE_THIS_ONE` written as code appears in the repo's code or
//   configuration (not counting code comments, tests or documents).
// It also gives red if it cannot look (K14): a guide or a `package.json` that cannot be read, an
// empty guides folder, an unclosed code block or backtick, or no name at all to look at.
import { existsSync, globSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { calledDirectly } from "../deploy/direct-call.mjs";
import { withoutComments } from "./check-advisory-locks.mjs";

/** The living guides: single files and folders whose every `.md` is looked at. */
export const GUIDES = {
  files: [
    // The first thing whoever arrives at the repo reads: it says how to install and how to test.
    "README.md",
    "docs/installation.md",
    // Whoever installs uses it to know which keys there are and how they are rotated (ADR 0113).
    "docs/security/key-inventory.md",
  ],
  folders: ["docs/deployment", "docs/connectors"],
};

/**
 * Paths an installation or a build creates: they are in `.gitignore` (the test checks it) and are not
 * looked for on disk, so that the result does not depend on whether this copy was already built.
 */
export const GENERATED = new Map([
  ["apps/web/.next", "what `pnpm build` leaves"],
  ["apps/web/src/server/connectors.generated.ts", "generated on every build and test (ADR 0081)"],
  ["deploy/server/.env", "written by `deploy/server/install.sh`"],
  ["deploy/server/backups", "the backups of an installation"],
]);

const EXAMPLE = "the example connector the guide has its reader create";

/**
 * Names a guide writes on purpose and the repo does not have, with their reason: `guide → name →
 * reason`. They are not looked for; an exception no guide uses gives red.
 */
export const EXCEPTIONS_LIST = new Map([
  [
    "docs/connectors/guide.md",
    new Map([
      ["packages/connector-spreadsheets", EXAMPLE],
      ["packages/connector-spreadsheets/src/testing/harness.ts", EXAMPLE],
      ["@mixto/connector-spreadsheets", EXAMPLE],
    ]),
  ],
  [
    "docs/deployment/serverless.md",
    new Map([
      ["deploy/examples/", "says where the per-platform examples will go once there are some"],
    ]),
  ],
]);

const ROOTS = ["apps/", "packages/", "deploy/", "scripts/", "docs/", ".github/"];
const CODE_FILE = ["apps", "packages", "deploy", "scripts", ".github"];
const SKIPPED = new Set([
  ...["node_modules", ".next", "dist", "build", ".turbo", "coverage", "out"],
  // What the end-to-end tests and an installation leave: it is only in some copies.
  ...["playwright-report", "test-results", "backups"],
]);
/** A copy's `.env` files hold its secrets: they are not opened. */
const ENV_LOCAL = /(^|\/)\.env(\.[^/]*)?$/;
/** Files where a written name does not prove something uses it: documents, examples and tests. */
const NOT_PROOF_OF_USE =
  /\.md$|\.env\.example$|\.(test|spec)\.[cm]?[jt]sx?$|^scripts\/check-guides\.mjs$/;
const JS = /\.[cm]?[jt]sx?$/;
const VARIABLE = /(?<![\w-])[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+(?![\w-])/g;
/** pnpm's own commands: they are not scripts of any `package.json`. */
const PNPM_BUILTINS = new Set([
  "add",
  "audit",
  "dlx",
  "install",
  "licenses",
  "list",
  "remove",
  "why",
]);

/**
 * A guide's code (`{ line, text }`, one entry per block line or per backtick span) and its links,
 * with what could not be read.
 */
export function guideParts(text) {
  const code = [];
  const links = [];
  const unreadable = [];
  const lines = text.split("\n");
  let fence = null;
  let paragraph = [];
  let start = 0;

  const closeParagraph = () => {
    if (paragraph.length === 0) return;
    const joined = paragraph.join("\n");
    const lineOf = (index) => start + joined.slice(0, index).split("\n").length;
    const prose = joined.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (whole, _, inside, index) => {
      code.push({ line: lineOf(index), text: inside.replace(/\n\s*/g, " ") });
      return whole.replace(/[^\n]/g, " ");
    });
    const loose = prose.indexOf("`");
    if (loose !== -1) unreadable.push({ line: lineOf(loose), what: "unclosed code backtick" });
    for (const m of prose.matchAll(/\]\(\s*<?([^)\s>]+)>?[^)]*\)/g)) {
      links.push({ line: lineOf(m.index), destination: m[1] });
    }
    paragraph = [];
  };

  lines.forEach((line, i) => {
    const marker = /^\s*(```+|~~~+)/.exec(line)?.[1];
    if (fence !== null) {
      if (marker?.startsWith(fence.marker)) fence = null;
      else code.push({ line: i + 1, text: line });
    } else if (marker !== undefined) {
      closeParagraph();
      fence = { marker, line: i + 1 };
    } else if (line.trim() === "" || /^\s*(\||#|[-*] |\d+\. )/.test(line)) {
      // A heading, a table row or a list item cuts the paragraph.
      closeParagraph();
      if (line.trim() !== "") {
        start = i;
        paragraph = [line];
      }
    } else {
      if (paragraph.length === 0) start = i;
      paragraph.push(line);
    }
  });
  closeParagraph();
  if (fence !== null) unreadable.push({ line: fence.line, what: "unclosed code block" });
  return { code, links, unreadable };
}

/** The repo paths a piece of code names. */
export function pathsIn(text) {
  const filePaths = [];
  for (const word of text.split(/[\s"'()[\]{},;=]+/)) {
    const cleaned = word
      .replace(/^\.\//, "")
      .replace(/[.:]+$/, "")
      .replace(/(?::\d+(?:-\d+)?|#.*)$/, "");
    if (ROOTS.some((root) => cleaned.startsWith(root)) && !cleaned.includes("…"))
      filePaths.push(cleaned);
  }
  return filePaths;
}

/** Each `pnpm …` of a piece of code: `{ pkg, script }`; `script` is null if it runs none. */
export function commandsIn(text) {
  const commands = [];
  const withoutNotes = text.replace(/(^|\s)#.*$/, "");
  for (const chunk of withoutNotes.split(/&&|\|\||[;|]/)) {
    const words = chunk.trim().split(/\s+/);
    for (let i = words.indexOf("pnpm"); i !== -1; i = -1) {
      let pkg = null;
      let script = null;
      for (let j = i + 1; j < words.length; j += 1) {
        const p = words[j];
        if (p === "--filter" || p === "-F") {
          j += 1;
          pkg = words[j] ?? "";
        } else if (p.startsWith("--filter=")) pkg = p.slice("--filter=".length);
        else if (p.startsWith("-") || p === "run") continue;
        else {
          script = p;
          break;
        }
      }
      if (script === "exec" || PNPM_BUILTINS.has(script)) script = null;
      // `pnpm 10` is the program's version, not a script.
      if (script !== null && !/^[a-z][\w:.-]*$/i.test(script)) script = null;
      commands.push({ pkg, script });
    }
  }
  return commands;
}

const pattern = (name) => name.replace(/<[^>]*>/g, "*");

function pathExists(root, filePath) {
  const wanted = pattern(filePath);
  if (!wanted.includes("*")) return existsSync(join(root, wanted));
  return (
    globSync(wanted, { cwd: root, exclude: (n) => String(n).includes("node_modules") }).length > 0
  );
}

/** The `package.json` files of the root, of `apps/` and of `packages/`: name → scripts. */
function packages(root) {
  const read = (filePath) => JSON.parse(readFileSync(join(root, filePath), "utf8"));
  const repoRoot = new Set(Object.keys(read("package.json").scripts ?? {}));
  const byName = new Map();
  for (const filePath of globSync("{apps,packages}/*/package.json", { cwd: root })) {
    const { name, scripts } = read(filePath);
    byName.set(name, new Set(Object.keys(scripts ?? {})));
  }
  return { repoRoot, byName };
}

function commandProblem({ pkg, script }, { repoRoot, byName }) {
  if (pkg === null) {
    if (script === null || repoRoot.has(script)) return null;
    return `\`pnpm ${script}\`: there is no \`${script}\` script in the root package.json`;
  }
  const name = pattern(pkg.replace(/^\.\.\.|\.\.\.$/g, ""));
  const shape = new RegExp(
    `^${name.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*")}$`,
  );
  const matching = [...byName].filter(([n]) => shape.test(n));
  if (matching.length === 0) return `\`--filter ${pkg}\`: there is no package with that name`;
  if (script === null || matching.some(([, scripts]) => scripts.has(script))) return null;
  return `\`pnpm --filter ${pkg} ${script}\`: the package has no \`${script}\` script`;
}

function* codeFiles(root, dir) {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const filePath = posix.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED.has(entry.name)) yield* codeFiles(root, filePath);
    } else if (entry.isFile() && !NOT_PROOF_OF_USE.test(filePath) && !ENV_LOCAL.test(filePath))
      yield filePath;
  }
}

/** All the names `LIKE_THIS_ONE` that the repo's code and configuration write. */
function codeVariables(root) {
  const names = new Set();
  for (const dir of CODE_FILE) {
    if (!existsSync(join(root, dir))) continue;
    for (const filePath of codeFiles(root, dir)) {
      const text = readFileSync(join(root, filePath), "utf8");
      const seen = JS.test(filePath) ? withoutComments(text, false) : text;
      for (const m of seen.matchAll(VARIABLE)) names.add(m[0]);
    }
  }
  return names;
}

/** What was looked at in the repo at `root` and its problems, one line for each. */
export function reviewGuides(root, options = {}) {
  const { guides = GUIDES, exceptions = EXCEPTIONS_LIST, generated = GENERATED } = options;
  const looked = { guides: 0, paths: 0, commands: 0, variables: 0 };
  const problems = [];
  const used = new Set();
  const usedGenerated = new Set();
  const notRead = (filePath, error) =>
    problems.push(`${filePath}:1: could not be read: ${error.message}`);

  const list = [...guides.files];
  for (const folder of guides.folders) {
    try {
      const inside = readdirSync(join(root, folder), { recursive: true })
        .filter((name) => name.endsWith(".md"))
        .map((name) => posix.join(folder, name));
      if (inside.length === 0) problems.push(`${folder}:1: it has no guide at all`);
      list.push(...inside.sort());
    } catch (error) {
      notRead(folder, error);
    }
  }

  let known;
  let variables;
  try {
    known = packages(root);
    variables = codeVariables(root);
  } catch (error) {
    notRead(error.path ?? "package.json", error);
    return { looked, problems };
  }

  for (const guide of list) {
    let text;
    try {
      text = readFileSync(join(root, guide), "utf8");
    } catch (error) {
      notRead(guide, error);
      continue;
    }
    looked.guides += 1;
    const { code, links, unreadable } = guideParts(text);
    for (const { line, what } of unreadable) problems.push(`${guide}:${line}: ${what}`);
    const mark = (line, what) => problems.push(`${guide}:${line}: ${what}`);
    const excepted = (name) => {
      if (!exceptions.get(guide)?.has(name)) return false;
      used.add(`${guide} ${name}`);
      return true;
    };
    const generatedFile = (filePath) => {
      const base = [...generated.keys()].find(
        (g) => filePath === g || filePath.startsWith(`${g}/`),
      );
      if (base !== undefined) usedGenerated.add(base);
      return base !== undefined;
    };
    for (const { line, destination } of links) {
      if (/^([a-z][\w+.-]*:|#|\/)/i.test(destination)) continue;
      looked.paths += 1;
      const filePath = posix.join(dirname(guide), destination.replace(/#.*$/, ""));
      if (excepted(destination) || generatedFile(filePath) || existsSync(join(root, filePath)))
        continue;
      mark(line, `the link \`${destination}\` leads nowhere`);
    }
    for (const { line, text: chunk } of code) {
      for (const filePath of pathsIn(chunk)) {
        looked.paths += 1;
        if (excepted(filePath) || generatedFile(filePath) || pathExists(root, filePath)) continue;
        mark(line, `the path \`${filePath}\` does not exist`);
      }
      for (const command of commandsIn(chunk)) {
        looked.commands += 1;
        if (excepted(command.pkg ?? `pnpm ${command.script}`)) continue;
        const problem = commandProblem(command, known);
        if (problem !== null) mark(line, problem);
      }
      for (const [name] of chunk.matchAll(VARIABLE)) {
        looked.variables += 1;
        if (excepted(name) || variables.has(name)) continue;
        mark(line, `the variable \`${name}\` does not appear in the repo's code`);
      }
    }
  }

  for (const [guide, names] of exceptions) {
    for (const name of names.keys()) {
      if (!used.has(`${guide} ${name}`)) {
        problems.push(`${guide}:1: the exception for \`${name}\` is no longer needed: remove it`);
      }
    }
  }
  for (const base of generated.keys()) {
    if (!usedGenerated.has(base)) {
      problems.push(`${list[0]}:1: no guide names \`${base}\`: remove it from GENERATED`);
    }
  }
  for (const [kind, howMany] of Object.entries(looked)) {
    if (howMany === 0) problems.push(`${list[0]}:1: nothing was looked at of: ${kind}`);
  }
  return { looked, problems };
}

if (calledDirectly(import.meta.url)) {
  const { looked, problems } = reviewGuides(process.cwd());
  const summary = `${looked.guides} guides, ${looked.paths} paths, ${looked.commands} pnpm commands and ${looked.variables} variables`;
  if (problems.length > 0) {
    console.error(`The guides name things the repo does not have (looked at ${summary}):`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log(`Guides up to date: ${summary}.`);
}
