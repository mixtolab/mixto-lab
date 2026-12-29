// The minimum of git the gate needs. Everything reads from git objects (main and the tip), never
// from what is on the PR's disk: the disk can hold anything.
import { execFileSync, spawnSync } from "node:child_process";

export function git(cwd, args, { tolerate = false } = {}) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
  if (r.status !== 0 && !tolerate) {
    // With no status, git did not even finish: it could not be spawned, or its output passed the limit.
    const reason = (r.stderr || "").trim() || r.error?.message || `exited with ${r.status}`;
    throw new Error(`git ${args.join(" ")}: ${reason}`);
  }
  return r.status === 0 ? r.stdout : null;
}

/** A path is a path: without this, git takes `app/[id]/a.ts` as a pattern matching other files. */
const LITERAL = "--literal-pathspecs";

/**
 * The content of a file at a revision, or null if it does not exist there. "Does not exist" is what
 * the revision's tree says; if the tree or the content cannot be read, it is an error and not a
 * null: a rule that counts zero because it did not read would go green without having looked (K14).
 */
export function show(cwd, ref, filePath) {
  if (git(cwd, [LITERAL, "ls-tree", "-z", ref, "--", filePath]) === "") return null;
  return git(cwd, ["show", `${ref}:${filePath}`]);
}

/** The paths of all the files of a revision. */
export function files(cwd, ref) {
  return git(cwd, ["ls-tree", "-r", "--name-only", "-z", ref]).split("\0").filter(Boolean);
}

/**
 * What changed between main and the tip: `{ status, filePath, previousPath }`. `A` added, `M`
 * changed, `D` deleted, `R` renamed or moved (with `previousPath`). Renames come from `git diff -M`.
 */
export function changes(cwd, main, tip) {
  const output = git(cwd, ["diff", "--name-status", "-M", "-z", main, tip]);
  const parts = output.split("\0").filter((x) => x !== "");
  const list = [];
  for (let i = 0; i < parts.length; ) {
    const status = parts[i++];
    if (status.startsWith("R") || status.startsWith("C")) {
      list.push({ status: "R", previousPath: parts[i++], filePath: parts[i++] });
    } else {
      list.push({ status: status[0], filePath: parts[i++], previousPath: null });
    }
  }
  return list;
}

/**
 * The diff of a file, in its hunks. It is requested as text: without this, a `.gitattributes` in the
 * PR (`*.test.ts -diff`) or a null byte leaves it as "Binary files differ", with no line to look at.
 */
function diffOf(cwd, main, tip, filePath, previousPath) {
  const filePaths =
    previousPath && previousPath !== filePath ? [previousPath, filePath] : [filePath];
  return git(cwd, [
    LITERAL,
    "diff",
    "-U0",
    "-M",
    "--text",
    "--no-ext-diff",
    "--no-textconv",
    main,
    tip,
    "--",
    ...filePaths,
  ]);
}

/**
 * The lines of a diff with their sign and, for added ones, their number at the tip. The headers
 * (`+++`, `---`) come before the first hunk: inside a hunk, a line that starts like that belongs to
 * the file.
 */
function diffLines(output) {
  const lines = [];
  let number = 0;
  let inHunk = false;
  for (const line of output.split("\n")) {
    const chunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (chunk) {
      number = Number(chunk[1]);
      inHunk = true;
    } else if (line.startsWith("diff --git ")) {
      inHunk = false;
    } else if (inHunk && line.startsWith("+")) {
      lines.push({ sign: "+", number, text: line.slice(1) });
      number += 1;
    } else if (inHunk && line.startsWith("-")) {
      lines.push({ sign: "-", text: line.slice(1) });
    }
  }
  return lines;
}

/** The lines the PR added to a file, with their line number at the tip. */
export function addedLines(cwd, main, tip, filePath, previousPath = null) {
  return diffLines(diffOf(cwd, main, tip, filePath, previousPath))
    .filter((line) => line.sign === "+")
    .map(({ number, text }) => ({ number, text }));
}

/** The lines the PR removed from a file. */
export function removedLines(cwd, main, tip, filePath, previousPath = null) {
  return diffLines(diffOf(cwd, main, tip, filePath, previousPath))
    .filter((line) => line.sign === "-")
    .map((line) => line.text);
}

/** Takes a revision's files out into a folder, without the `.git` folder. */
export function extract(cwd, ref, destination) {
  execFileSync(
    "sh",
    ["-c", 'git -C "$1" archive "$2" | tar -x -C "$3"', "sh", cwd, ref, destination],
    {
      stdio: ["ignore", "ignore", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    },
  );
}

export function resolve(cwd, ref) {
  return git(cwd, ["rev-parse", "--verify", `${ref}^{commit}`]).trim();
}

export function isAncestor(cwd, ancestor, tip) {
  return git(cwd, ["merge-base", "--is-ancestor", ancestor, tip], { tolerate: true }) !== null;
}

export function dirty(cwd) {
  return git(cwd, ["status", "--porcelain", "--untracked-files=no"]).trim() !== "";
}
